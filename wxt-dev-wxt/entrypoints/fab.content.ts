import {reportClaimConfirmed} from "@/entrypoints/utils/claimReport.ts";
import { oncePerPageRun } from "@/entrypoints/utils/oncePerPageRun.ts";
import { browser } from "wxt/browser";
import { FreeGamesResponse } from "@/entrypoints/types/freeGamesResponse.ts";
import { Platforms } from "@/entrypoints/enums/platforms.ts";
import { closeCurrentTab, onClaimMessage } from "@/entrypoints/utils/contentMessaging.ts";
import { recordLoginState } from "@/entrypoints/utils/loginState.ts";
import {
    fabAddToLibrary,
    fabCsrfToken,
    fabListingUid,
    FabClaimOutcome,
    FAB_ORIGIN,
    fetchFabFreeContent,
} from "@/entrypoints/utils/fabAssets.ts";
import { runtimeContentScriptOptions } from "@/entrypoints/utils/runtimeContentScripts.ts";
import { wait } from "@/entrypoints/utils/helpers.ts";

const { matches, runAt, allFrames, registration } = runtimeContentScriptOptions('fab');

// This script is both the fallback listing (a background fetch answers Cloudflare with 403)
// and the claim path: the /i/ API only goes through with the page's own cookies.

export default defineContentScript({
    matches, runAt, allFrames, registration,
    main(_: any) {
        if (!oncePerPageRun('_myFabContentScriptInjected' as keyof Window)) {
            return;
        }
        // Any fab.com page records the session, so a visit after signing in clears a
        // stored "signed out". Not awaited, so it can't delay a claim.
        void recordFabLogin();

        onClaimMessage({ getFreeGames: listFreeContent, claimGames: claimCurrentListing });

        async function recordFabLogin(): Promise<void> {
            try {
                const response = await fetch(`${FAB_ORIGIN}/i/users/me`, {
                    credentials: "include",
                    headers: { Accept: "application/json" },
                });
                if (response.status === 200) await recordLoginState(Platforms.Fab, true);
                else if (response.status === 401) await recordLoginState(Platforms.Fab, false);
            } catch {
                // No signal: the last known state stands.
            }
        }

        // The fallback listing tab: sends the whole free list and lets the background
        // decide what still needs a claim tab.
        async function listFreeContent(): Promise<void> {
            try {
                const { games, loginState } = await fetchFabFreeContent();
                if (loginState !== null) await recordLoginState(Platforms.Fab, loginState);
                if (games.length > 0) {
                    const freeGamesResponse: FreeGamesResponse = { freeGames: games, loggedIn: true };
                    await browser.runtime.sendMessage({
                        target: 'background',
                        action: 'claimFreeGames',
                        data: freeGamesResponse,
                    });
                }
            } catch (error: unknown) {
                console.error("[fab] free listing failed:", error);
            } finally {
                await closeCurrentTab();
            }
        }

        type ClaimAttempt = { outcome: FabClaimOutcome | "manual"; note: string };

        // Runs on the /listings/{uid} page the background opened. The direct API claims
        // permanent-free items; a -100% batch item needs Fab's own checkout, which today
        // only the user finishes: the tab reports "manual" and hands the page over.
        async function claimCurrentListing(): Promise<void> {
            let attempt: ClaimAttempt = { outcome: "failed", note: "" };
            try {
                attempt = await claimAndReport();
            } finally {
                try {
                    await browser.runtime.sendMessage({
                        target: 'background',
                        action: 'fabClaimResult',
                        data: { outcome: attempt.outcome, note: attempt.note },
                    });
                    if (attempt.outcome === "claimed" || attempt.outcome === "already-claimed") {
                        await reportClaimConfirmed({platform: Platforms.Fab});
                    }
                } catch (error: unknown) {
                    console.error("[fab] could not report the claim:", error);
                }
                await closeCurrentTab();
            }
        }

        async function claimAndReport(): Promise<ClaimAttempt> {
            const uid = fabListingUid(location.href);
            if (!uid) return { outcome: "failed", note: "not a listing page" };
            const csrfToken = fabCsrfToken(document.cookie);
            if (!csrfToken) return { outcome: "signed-out", note: "no csrf cookie" };

            // The page's own detail says which path applies: a base price of zero goes
            // through the API, a discount of zero needs the checkout.
            const offer = await readOffer(uid);
            if (!offer) return { outcome: "failed", note: "no free offer on the listing" };

            if (offer.isPermanent) {
                return { outcome: await fabAddToLibrary(uid, offer.offerId, csrfToken), note: "" };
            }

            const clicked = await clickOwnClaimButton();
            if (!clicked) return { outcome: "failed", note: "no claim button on the page" };
            const frameHost = await waitForCheckoutFrame();
            return frameHost
                ? { outcome: "manual", note: `checkout frame on ${frameHost} needs you to finish the order` }
                : { outcome: "failed", note: "no checkout appeared" };
        }

        async function readOffer(uid: string): Promise<{ offerId: string; isPermanent: boolean } | null> {
            try {
                const response = await fetch(`${FAB_ORIGIN}/i/listings/${uid}`, {
                    credentials: "include",
                    headers: { Accept: "application/json" },
                });
                if (!response.ok) return null;
                const body = (await response.json().catch(() => null)) as { licenses?: unknown } | null;
                const licenses = Array.isArray(body?.licenses) ? body!.licenses as { offerId?: string; priceTier?: { price?: number | string | null; discountedPrice?: number | string | null } }[] : [];
                for (const license of licenses) {
                    const offerId = license.offerId;
                    if (typeof offerId !== "string" || !offerId) continue;
                    const price = Number(license.priceTier?.price);
                    const discounted = Number(license.priceTier?.discountedPrice);
                    if (price === 0) return { offerId, isPermanent: true };
                    if (discounted === 0) return { offerId, isPermanent: false };
                }
                return null;
            } catch {
                return null;
            }
        }

        // The CTA wording varies ("Buy now", "Get", "Add to my library"); the EULA tick
        // comes before it when Fab shows the modal.
        async function clickOwnClaimButton(): Promise<boolean> {
            await acceptEulaIfShown();
            const button = Array.from(document.querySelectorAll<HTMLButtonElement>("button"))
                .find((candidate) => /^(buy now|get|add to my library|get now|get.*free)/i.test((candidate.textContent ?? "").trim()));
            if (!button) return false;
            button.click();
            return true;
        }

        async function acceptEulaIfShown(): Promise<void> {
            if (!document.querySelector('[class*="eula" i]')) return;
            const agree = document.querySelector<HTMLInputElement>('input[type="checkbox"]:not(:checked)');
            if (agree) {
                agree.click();
                await wait(300);
            }
            const accept = Array.from(document.querySelectorAll<HTMLButtonElement>("button"))
                .find((button) => /^accept/i.test((button.textContent ?? "").trim()));
            if (accept) {
                accept.click();
                await wait(300);
            }
        }

        // The checkout opens as a same-page iframe whose src carries /payment/web/purchase.
        async function waitForCheckoutFrame(): Promise<string | null> {
            for (let attempt = 0; attempt < 16; attempt++) {
                const frame = document.querySelector<HTMLIFrameElement>('iframe[src*="/payment/web/purchase"]');
                if (frame?.src) {
                    try {
                        return new URL(frame.src).host;
                    } catch {
                        return frame.src;
                    }
                }
                await wait(1000);
            }
            return null;
        }
    },
});
