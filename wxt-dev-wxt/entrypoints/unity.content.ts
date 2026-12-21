import {reportClaimConfirmed} from "@/entrypoints/utils/claimReport.ts";
import { oncePerPageRun } from "@/entrypoints/utils/oncePerPageRun.ts";
import { browser } from "wxt/browser";
import { Platforms } from "@/entrypoints/enums/platforms.ts";
import { closeCurrentTab, onClaimMessage } from "@/entrypoints/utils/contentMessaging.ts";
import { detectAndRecordLoginState, recordLoginState } from "@/entrypoints/utils/loginState.ts";
import {
    unityAddToDownload,
    unityAssetId,
    UnityClaimOutcome,
    unityCsrfToken,
} from "@/entrypoints/utils/unityAssets.ts";
import { runtimeContentScriptOptions } from "@/entrypoints/utils/runtimeContentScripts.ts";
import { waitForPageLoad } from "@/entrypoints/utils/helpers.ts";

const { matches, runAt, allFrames, registration } = runtimeContentScriptOptions('unity');

// The claim runs from any assetstore.unity.com page: the addToDownload mutation only
// needs the site's _csrf cookie, which the package page the background opened carries.

export default defineContentScript({
    matches, runAt, allFrames, registration,
    main(_: any) {
        if (!oncePerPageRun('_myUnityContentScriptInjected' as keyof Window)) {
            return;
        }
        // Any assetstore.unity.com page records the session, so a visit after signing
        // in clears a stored "signed out". Not awaited, so it can't delay a claim.
        void detectAndRecordLoginState(Platforms.Unity);
        onClaimMessage({ claimGames: claimCurrentAsset });

        // Runs on the /packages/package/{id} page the background opened.
        async function claimCurrentAsset(): Promise<void> {
            let outcome: UnityClaimOutcome = "failed";
            try {
                outcome = await claimAndReport();
            } finally {
                try {
                    await browser.runtime.sendMessage({
                        target: 'background',
                        action: 'unityClaimResult',
                        data: { outcome },
                    });
                    if (outcome === "claimed" || outcome === "already-claimed") {
                        await reportClaimConfirmed({platform: Platforms.Unity});
                    }
                } catch (error: unknown) {
                    console.error("[unity] could not report the claim:", error);
                }
                await closeCurrentTab();
            }
        }

        async function claimAndReport(): Promise<UnityClaimOutcome> {
            await waitForPageLoad();
            const id = unityAssetId(location.href) ?? readIdFromPage();
            if (!id) return "failed";
            const csrfToken = unityCsrfToken(document.cookie);
            if (!csrfToken) return "signed-out";
            return unityAddToDownload(id, csrfToken);
        }

        // A listing page could hand a claim over too, if the address ever stops carrying
        // the id.
        function readIdFromPage(): string | null {
            const links = document.querySelectorAll<HTMLAnchorElement>('a[href*="/packages/"]');
            for (const link of links) {
                const id = unityAssetId(link.href);
                if (id) return id;
            }
            return null;
        }
    },
});
