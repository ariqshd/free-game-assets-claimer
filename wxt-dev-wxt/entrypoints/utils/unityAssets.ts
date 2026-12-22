import { parse } from 'node-html-parser';
import { assertStoreOk } from "@/entrypoints/utils/network.ts";
import { FreeGame } from "@/entrypoints/types/freeGame.ts";
import { Platforms } from "@/entrypoints/enums/platforms.ts";
import { LoginState, QueryRoot, readUnityLoginState } from "@/entrypoints/utils/loginState.ts";

// Unity Asset Store protocol, reimplemented from the storefront's own GraphQL: claiming a
// $0 asset is the addToDownload mutation with the readable _csrf cookie. No official API
// exists; the weekly coupon promo (a cart flow) has no claim path here.

export const UNITY_TOP_FREE_URL = "https://assetstore.unity.com/top-assets/top-free";
export const UNITY_GRAPHQL_URL = "https://assetstore.unity.com/api/graphql";

const PACKAGE_ID_RE = /\/packages\/package\/(\d+)(?:[/?#]|$)/;
// Listing cards may link the slug form: /tools/prototype--8321.
const PACKAGE_SLUG_ID_RE = /-(\d+)(?:[/?#]|$)/;

export const UNITY_CLAIMED_KEY = "unityClaimed";
export const UNITY_CLAIM_ATTEMPTS_KEY = "unityClaimAttempts";

export function unityAssetId(url: string | undefined): string | null {
    const source = url ?? "";
    return PACKAGE_ID_RE.exec(source)?.[1] ?? PACKAGE_SLUG_ID_RE.exec(source)?.[1] ?? null;
}

export function unityAssetUrl(id: string): string {
    return `https://assetstore.unity.com/packages/package/${id}`;
}

function ownText(node: ReturnType<QueryRoot["querySelector"]> | null): string {
    return String((node as { text?: string } | null)?.text ?? "").replace(/\s+/g, " ").trim();
}

function hasExactText(card: QueryRoot, expected: string): boolean {
    const target = expected.toLowerCase();
    const leaves = (card as unknown as { querySelectorAll(selector: string): QueryRoot[] }).querySelectorAll("*");
    for (const leaf of leaves) {
        // Element children only: a leaf with just its text (a price or status label) reads.
        const children = (leaf as unknown as { children?: unknown[] }).children ?? [];
        if (children.length === 0 && ownText(leaf as ReturnType<QueryRoot["querySelector"]>).toLowerCase() === target) return true;
    }
    return false;
}

function hasExactAny(card: QueryRoot, expected: readonly string[]): boolean {
    return expected.some((text) => hasExactText(card, text));
}

const OWNED_LABELS = ["you own this asset", "purchased", "purchased seat(s)", "open in unity"];

// One listing card: the product link inside it is the identity. The storefront serves two
// generations of markup — the new one marks cards with data-test hooks, the legacy one
// (top-free included) is hashed classes with "FREE" / "Add to My Assets" as text — so the
// card is found from the link itself: its largest ancestor that still holds exactly one
// package id.
export type UnityCard = {
    id: string;
    title: string;
    game: FreeGame;
};

function packageLinksOf(root: QueryRoot): { link: QueryRoot; href: string; id: string }[] {
    const links = (root as unknown as { querySelectorAll(selector: string): QueryRoot[] })
        .querySelectorAll('a[href*="/packages/"]');
    const results: { link: QueryRoot; href: string; id: string }[] = [];
    for (const link of links) {
        const href = (link as unknown as { getAttribute(name: string): string | null }).getAttribute("href") ?? "";
        const id = unityAssetId(href);
        if (id) results.push({ link, href, id });
    }
    return results;
}

function distinctPackageIds(node: QueryRoot): number {
    return new Set(packageLinksOf(node).map((entry) => entry.id)).size;
}

// Walks up while the ancestor holds only this card's package id; the first ancestor with a
// second id is the grid around the cards.
function cardOf(link: QueryRoot): QueryRoot {
    let card = link;
    for (;;) {
        const parent = (card as unknown as { parentNode?: QueryRoot | null }).parentNode;
        if (!parent || distinctPackageIds(parent) > 1) return card;
        card = parent;
    }
}


export function parseUnityFreeCards(root: QueryRoot): UnityCard[] {
    const results: UnityCard[] = [];
    const seenIds = new Set<string>();
    for (const { link, id } of packageLinksOf(root)) {
        if (seenIds.has(id)) continue;
        seenIds.add(id);

        const card = cardOf(link);
        // Only a card whose own price label reads Free counts; a title like "Free Camera"
        // must not slip through, and neither must a paid one.
        if (!hasExactText(card, "free")) continue;
        if (hasExactAny(card, OWNED_LABELS)) continue;

        const titleLink = packageLinksOf(card)
            .map((entry) => entry.link)
            .find((candidate) => {
                const label = (candidate as unknown as { getAttribute(name: string): string | null }).getAttribute("aria-label");
                return (label && label.trim()) || ownText(candidate);
            });
        const label = titleLink ? (titleLink as unknown as { getAttribute(name: string): string | null }).getAttribute("aria-label") : null;
        const title = (label && label.trim()) || (titleLink ? ownText(titleLink) : "") || `Unity asset ${id}`;
        results.push({
            id,
            title,
            game: {
                title,
                platform: Platforms.Unity,
                link: unityAssetUrl(id),
                img: "",
            },
        });
    }
    return results;
}

// Background use: SSR HTML carries the cards. The page's embedded state names the
// signed-in user, so a filled username from the worker's own fetch is proof of a session.
export async function fetchUnityFreeAssets(fetchImpl: typeof fetch = fetch): Promise<{ games: FreeGame[]; loginState: LoginState }> {
    const response = assertStoreOk(await fetchImpl(UNITY_TOP_FREE_URL, { credentials: "include" }), "Unity's top-free page");
    const html = await response.text();
    const cards = parseUnityFreeCards(parse(html));
    return { games: cards.map((card) => card.game), loginState: readUnityLoginState(html) };
}

// The definitive sign-in probe: the My Assets query only answers a session (the anonymous
// POST is rejected with a csrf/auth error — verified live, Dec 2026). The CSRF token comes
// from the page's cookie, so this runs in the store page's context, not the worker's.
export async function unityProbeLogin(csrfToken: string | null, fetchImpl: typeof fetch = fetch): Promise<LoginState> {
    if (!csrfToken) return null;
    try {
        const response = await fetchImpl(UNITY_GRAPHQL_URL, {
            method: "POST",
            credentials: "include",
            headers: {
                "content-type": "application/json",
                "x-csrf-token": csrfToken,
                "x-requested-with": "XMLHttpRequest",
                accept: "application/json",
            },
            body: JSON.stringify({ query: "query { searchMyAssets(page: 1, pageSize: 1) { total } }", variables: {} }),
        });
        if (response.status === 401 || response.status === 403) return false;
        if (!response.ok) return null;
        const body = (await response.json().catch(() => null)) as
            { data?: { searchMyAssets?: { total?: unknown } }; errors?: { message?: string }[] } | null;
        if (body?.data?.searchMyAssets && typeof body.data.searchMyAssets.total === "number") return true;
        const message = String(body?.errors?.[0]?.message ?? "");
        if (/login|auth/i.test(message)) return false;
        return null;
    } catch {
        return null;
    }
}

// The _csrf cookie is the mutation's CSRF token (readable, HttpOnly not set on it).
export function unityCsrfToken(cookie: string): string | null {
    const match = /(?:^|;\s*)_csrf=([^;]*)/.exec(cookie);
    return match ? decodeURIComponent(match[1]) : null;
}

export type UnityClaimOutcome = "claimed" | "already-claimed" | "signed-out" | "failed";

const UNITY_CLAIM_REPORTS: readonly UnityClaimOutcome[] = ["claimed", "already-claimed", "signed-out", "failed"];

export function parseUnityClaimOutcome(value: unknown): UnityClaimOutcome | null {
    return UNITY_CLAIM_REPORTS.find((report) => report === value) ?? null;
}

// The storefront's own mutation, with its own headers. An owned asset answers with GraphQL
// errors rather than a second entitlement.
export async function unityAddToDownload(
    id: string,
    csrfToken: string,
    fetchImpl: typeof fetch = fetch
): Promise<UnityClaimOutcome> {
    const payload = {
        query: 'mutation AddToDownload($id: String!) { addToDownload(id: $id) { id userEntitlement { id orderId grantTime __typename } __typename } }',
        variables: { id },
        operationName: "AddToDownload",
    };
    try {
        const response = await fetchImpl(UNITY_GRAPHQL_URL, {
            method: "POST",
            credentials: "include",
            headers: {
                "content-type": "application/json",
                "x-csrf-token": csrfToken,
                "x-requested-with": "XMLHttpRequest",
                "operations": "AddToDownload",
                "x-source": "storefront, storefront",
            },
            body: JSON.stringify(payload),
        });
        if (response.status === 401 || response.status === 403) return "signed-out";
        if (!response.ok) return "failed";
        const body = (await response.json().catch(() => null)) as
            { data?: { addToDownload?: unknown }; errors?: { message?: string }[] } | null;
        if (body?.data?.addToDownload) return "claimed";
        const firstMessage = String(body?.errors?.[0]?.message ?? "");
        if (/already/i.test(firstMessage)) return "already-claimed";
        return "failed";
    } catch {
        return "failed";
    }
}
