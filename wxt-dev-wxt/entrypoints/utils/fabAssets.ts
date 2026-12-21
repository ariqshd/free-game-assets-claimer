import { assertStoreOk, NetworkError } from "@/entrypoints/utils/network.ts";
import { FreeGame } from "@/entrypoints/types/freeGame.ts";
import { Platforms } from "@/entrypoints/enums/platforms.ts";
import { LoginState } from "@/entrypoints/utils/loginState.ts";

// Fab (fab.com) protocol, reimplemented from the shapes its own site uses (its undocumented
// /i/ REST endpoints). No official API exists; the Cloudflare front only answers a real
// browser session, which is why this runs in the store page's own context.
//
// Permanent free: search ?is_free=1, then POST /i/listings/{uid}/add-to-library with the
// offer's id. Limited-time (-100%) items answer {"detail":{"offerId":["Not free."]}} there:
// they need the page's own checkout, which only the user finishes today.

export const FAB_ORIGIN = "https://www.fab.com";
// The fallback listing tab lands here; the page lists both free pools.
export const FAB_LISTING_URL = `${FAB_ORIGIN}/limited-time-free`;

const LISTING_URL_RE = /\/listings\/([0-9a-f-]{36})/i;

export type FabLicense = {
    slug?: string;
    offerId?: string;
    priceTier?: {
        price?: number | string | null;
        discountedPrice?: number | string | null;
        discountEndDate?: string | null;
    };
};

export type FabListing = {
    uid?: string;
    title?: string;
    licenses?: FabLicense[];
};

export function fabListingUid(url: string | undefined): string | null {
    const match = LISTING_URL_RE.exec(url ?? "");
    return match ? match[1] : null;
}

export function fabListingUrl(uid: string): string {
    return `${FAB_ORIGIN}/listings/${uid}`;
}

function toNumber(value: number | string | null | undefined): number | null {
    if (typeof value === "number") return Number.isFinite(value) ? value : null;
    if (typeof value === "string") {
        const parsed = Number(value);
        return Number.isFinite(parsed) ? parsed : null;
    }
    return null;
}

// A license is claimable now when its base price is zero, or its discount takes it to zero
// (limited-time). Only a base-price-zero offer goes through the direct API; the rest are
// discounted ones the API refuses.
export function readableFabOffer(license: FabLicense | undefined): { offerId: string; isPermanent: boolean; endsAt: string | null } | null {
    const offerId = license?.offerId;
    if (typeof offerId !== "string" || offerId.length === 0) return null;
    const tier = license?.priceTier;
    const price = toNumber(tier?.price);
    const discounted = toNumber(tier?.discountedPrice);
    const isFreeNow = price === 0 || discounted === 0;
    if (!isFreeNow) return null;
    return {
        offerId,
        isPermanent: price === 0,
        endsAt: typeof tier?.discountEndDate === "string" && tier.discountEndDate ? tier.discountEndDate : null,
    };
}

export function fabOfferToUse(licenses: FabLicense[] | undefined): { offerId: string; isPermanent: boolean; endsAt: string | null } | null {
    const readable = (licenses ?? []).map(readableFabOffer).filter((offer): offer is NonNullable<typeof offer> => offer !== null);
    if (readable.length === 0) return null;
    // The professional license is the useful one for most buyers; otherwise the first free offer.
    const professional = readable.find((offer, index) => (licenses ?? [])[index]?.slug === "professional");
    return professional ?? readable[0];
}

export function listingToGame(listing: FabListing, offer: { offerId: string; isPermanent: boolean; endsAt: string | null }): FreeGame | null {
    const uid = listing?.uid;
    if (typeof uid !== "string" || LISTING_URL_RE.test(uid)) return null;
    return {
        title: typeof listing.title === "string" && listing.title ? listing.title : `Fab listing ${uid}`,
        platform: Platforms.Fab,
        link: fabListingUrl(uid),
        img: "",
        description: offer.isPermanent ? undefined : "Limited-time free on Fab",
        endDate: offer.endsAt ?? undefined,
    };
}

// The blade answers the current limited-time batch. `isLimitedFreeContent` is the blade's own
// top-level flag: the whole answer is the limited-time batch (verified live, Dec 2026), so
// its tiles all count once the flag is set.
export function parseFreeBlade(body: unknown): { listing: FabListing; offer: NonNullable<ReturnType<typeof readableFabOffer>> }[] {
    if (typeof body !== "object" || body === null) return [];
    if ((body as { isLimitedFreeContent?: unknown }).isLimitedFreeContent !== true) return [];
    const tiles = (body as { tiles?: unknown }).tiles;
    if (!Array.isArray(tiles)) return [];
    const results: { listing: FabListing; offer: NonNullable<ReturnType<typeof readableFabOffer>> }[] = [];
    for (const tile of tiles) {
        if (typeof tile !== "object" || tile === null) continue;
        const listing = (tile as { listing?: unknown }).listing;
        if (typeof listing !== "object" || listing === null) continue;
        const offer = fabOfferToUse((listing as FabListing).licenses);
        if (!offer) continue;
        results.push({ listing: listing as FabListing, offer });
    }
    return results;
}

// Cursor pagination: {results: [...], cursors: {next}}, next null at the end.
export function parseFreeSearchPage(body: unknown): { listings: FabListing[]; nextCursor: string | null } {
    if (typeof body !== "object" || body === null) throw new StoreChangedErrorLike();
    const record = body as { results?: unknown; cursors?: { next?: unknown } };
    if (!Array.isArray(record.results)) throw new StoreChangedErrorLike();
    const listings = record.results.filter((entry): entry is FabListing => typeof entry === "object" && entry !== null && typeof (entry as FabListing).uid === "string");
    const next = record.cursors?.next;
    return { listings, nextCursor: typeof next === "string" && next ? next : null };
}

// Thrown where the caller's own classifyFailure decides the health problem; kept local so
// this module needs no import cycle with health.ts.
export class StoreChangedErrorLike extends Error {
    constructor() {
        super("Fab's free listing answered in an unexpected shape");
    }
}

export type FabLoginProbe = LoginState;

// Any fab.com page's context: 200 signed in, 401 signed out, anything else no signal.
export async function probeFabLogin(fetchImpl: typeof fetch = fetch): Promise<FabLoginProbe> {
    try {
        const response = await fetchImpl(`${FAB_ORIGIN}/i/users/me`, {
            credentials: "include",
            headers: { Accept: "application/json" },
        });
        if (response.status === 200) return true;
        if (response.status === 401) return false;
        return null;
    } catch {
        return null;
    }
}

// The CSRF token rides the readable fab_csrftoken cookie (set by GET /i/csrf, one year).
export function fabCsrfToken(cookie: string): string | null {
    const match = /(?:^|;\s*)fab_csrftoken=([^;]*)/.exec(cookie);
    return match ? decodeURIComponent(match[1]) : null;
}

// Only a confirmed claim (the API said yes, or the store's own states said owned) is done;
// anything else listed is claimed again, at most once a day.
export const FAB_CLAIMED_KEY = "fabClaimed";
export const FAB_CLAIM_ATTEMPTS_KEY = "fabClaimAttempts";

// Only a mark for the popup and problem reports: the claimed record, not this flag,
// decides what's claimed.
export function withFabClaimStatus(games: FreeGame[], claimedUids: readonly string[]): FreeGame[] {
    if (claimedUids.length === 0) return games;
    const claimed = new Set(claimedUids);
    return games.map((game) => {
        const uid = fabListingUid(game.link);
        return uid !== null && claimed.has(uid) ? {...game, claimed: true} : game;
    });
}

export type FabClaimOutcome = "claimed" | "already-claimed" | "signed-out" | "not-free" | "failed";

const FAB_CLAIM_REPORTS: readonly FabClaimOutcome[] = ["claimed", "already-claimed", "signed-out", "not-free", "failed"];

export function parseFabClaimOutcome(value: unknown): FabClaimOutcome | null {
    return FAB_CLAIM_REPORTS.find((report) => report === value) ?? null;
}

// Permanent-free claim: the direct API. A limited-time item answers "Not free." — the tab
// then tries the page's own buttons instead (see fab.content.ts).
export async function fabAddToLibrary(
    uid: string,
    offerId: string,
    csrfToken: string,
    fetchImpl: typeof fetch = fetch
): Promise<FabClaimOutcome> {
    const form = new FormData();
    form.append("offer_id", offerId);
    try {
        const response = await fetchImpl(`${FAB_ORIGIN}/i/listings/${uid}/add-to-library`, {
            method: "POST",
            credentials: "include",
            headers: {
                "x-csrftoken": csrfToken,
                "x-requested-with": "XMLHttpRequest",
                Accept: "application/json, text/plain, */*",
            },
            body: form,
        });
        if (response.status === 401 || response.status === 403) return "signed-out";
        if (response.status === 200 || response.status === 204) return "claimed";
        // The discount-priced item the direct API refuses; a changed endpoint fails.
        if (response.status === 400) {
            const body = (await response.json().catch(() => null)) as { detail?: { offerId?: string[] } } | null;
            if (body?.detail?.offerId?.includes("Not free.")) return "not-free";
        }
        return "failed";
    } catch {
        return "failed";
    }
}

export async function fetchFabOwnedStates(
    uids: readonly string[],
    csrfToken: string,
    fetchImpl: typeof fetch = fetch
): Promise<Set<string>> {
    if (uids.length === 0) return new Set();
    const query = uids.map((uid) => `listing_ids=${encodeURIComponent(uid)}`).join("&");
    try {
        const response = await fetchImpl(`${FAB_ORIGIN}/i/users/me/listings-states?${query}`, {
            credentials: "include",
            headers: {
                "x-csrftoken": csrfToken,
                "x-requested-with": "XMLHttpRequest",
                Accept: "application/json, text/plain, */*",
            },
        });
        if (!response.ok) return new Set();
        const body = (await response.json().catch(() => null)) as unknown;
        if (!Array.isArray(body)) return new Set();
        const owned = new Set<string>();
        for (const entry of body) {
            if (typeof entry === "object" && entry !== null
                && typeof (entry as { uid?: unknown }).uid === "string"
                && (entry as { acquired?: unknown }).acquired === true) {
                owned.add((entry as { uid: string }).uid);
            }
        }
        return owned;
    } catch {
        return new Set();
    }
}

export type FabFreeContent = {
    games: FreeGame[];
    // uid -> offer, for the claim tab to reuse without a second detail lookup.
    offers: Record<string, { offerId: string; isPermanent: boolean }>;
    loginState: FabLoginProbe;
};

// The whole listing, both pools, from a page's own context. Limited-time first (the batch
// rotates every two weeks), then up to a page of permanent-free results, oldest claims marked.
export async function fetchFabFreeContent(fetchImpl: typeof fetch = fetch): Promise<FabFreeContent> {
    const loginState = await probeFabLogin(fetchImpl);
    const cookie = await readFabCookie();
    const csrfToken = fabCsrfToken(cookie);
    const games: FreeGame[] = [];
    const offers: Record<string, { offerId: string; isPermanent: boolean }> = {};

    const bladeResponse = await fetchImpl(`${FAB_ORIGIN}/i/blades/free_content_blade`, {
        credentials: "include",
        headers: { Accept: "application/json" },
    });
    // Cloudflare refusing even the page's context: the caller's fallback is a reload, so
    // surface as network rather than "changed".
    if (bladeResponse.status === 403) throw new NetworkError("Fab's free-content blade answered 403");
    const blade = (await bladeResponse.json().catch(() => null)) as unknown;
    for (const { listing, offer } of parseFreeBlade(blade)) {
        const game = listingToGame(listing, offer);
        if (!game || typeof listing.uid !== "string") continue;
        games.push(game);
        offers[listing.uid] = { offerId: offer.offerId, isPermanent: offer.isPermanent };
    }

    const searchResponse = await fetchImpl(`${FAB_ORIGIN}/i/listings/search?is_free=1&sort_by=-createdAt`, {
        credentials: "include",
        headers: { Accept: "application/json" },
    });
    if (searchResponse.ok) {
        const search = parseFreeSearchPage(await searchResponse.json().catch(() => null));
        const seen = new Set(games.map((game) => fabListingUid(game.link)));
        for (const listing of search.listings) {
            const uid = listing.uid;
            if (!uid || seen.has(uid)) continue;
            const offer = fabOfferToUse(listing.licenses);
            if (!offer || !offer.isPermanent) continue;
            const game = listingToGame(listing, offer);
            if (!game) continue;
            games.push(game);
            offers[uid] = { offerId: offer.offerId, isPermanent: offer.isPermanent };
        }
    }

    if (csrfToken && games.length > 0) {
        const uids = games.map((game) => fabListingUid(game.link)).filter((uid): uid is string => uid !== null);
        const owned = await fetchFabOwnedStates(uids, csrfToken, fetchImpl);
        for (const game of games) {
            const uid = fabListingUid(game.link);
            if (uid && owned.has(uid)) game.claimed = true;
        }
    }

    return { games, offers, loginState };
}

// Content-script only: document.cookie is the page's own jar.
async function readFabCookie(): Promise<string> {
    try {
        return typeof document !== "undefined" ? document.cookie : "";
    } catch {
        return "";
    }
}

// Background use: the same listing without the page's cookie jar. A Cloudflare refusal
// throws and the run falls back to a tab.
export async function fetchFabFreeContentBackground(fetchImpl: typeof fetch = fetch): Promise<FabFreeContent & { bladeTiles: number; searchResults: number }> {
    const bladeResponse = await fetchImpl(`${FAB_ORIGIN}/i/blades/free_content_blade`, {
        credentials: "include",
        headers: { Accept: "application/json" },
    });
    const blade = (await assertStoreOk(bladeResponse, "Fab's free-content blade").json().catch(() => null)) as unknown;
    const bladeParsed = parseFreeBlade(blade);
    const games: FreeGame[] = [];
    const offers: Record<string, { offerId: string; isPermanent: boolean }> = {};
    for (const { listing, offer } of bladeParsed) {
        const game = listingToGame(listing, offer);
        if (!game || typeof listing.uid !== "string") continue;
        games.push(game);
        offers[listing.uid] = { offerId: offer.offerId, isPermanent: offer.isPermanent };
    }

    let searchResults = 0;
    const searchResponse = await fetchImpl(`${FAB_ORIGIN}/i/listings/search?is_free=1&sort_by=-createdAt`, {
        credentials: "include",
        headers: { Accept: "application/json" },
    });
    if (searchResponse.ok) {
        const search = parseFreeSearchPage(await searchResponse.json().catch(() => null));
        searchResults = search.listings.length;
        const seen = new Set(games.map((game) => fabListingUid(game.link)));
        for (const listing of search.listings) {
            const uid = listing.uid;
            if (!uid || seen.has(uid)) continue;
            const offer = fabOfferToUse(listing.licenses);
            if (!offer || !offer.isPermanent) continue;
            const game = listingToGame(listing, offer);
            if (!game) continue;
            games.push(game);
            offers[uid] = { offerId: offer.offerId, isPermanent: offer.isPermanent };
        }
    }
    return { games, offers, loginState: null, bladeTiles: bladeParsed.length, searchResults };
}
