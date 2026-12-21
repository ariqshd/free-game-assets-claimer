import { parse } from 'node-html-parser';
import { assertStoreOk } from "@/entrypoints/utils/network.ts";
import { FreeGame } from "@/entrypoints/types/freeGame.ts";
import { Platforms } from "@/entrypoints/enums/platforms.ts";
import { QueryRoot } from "@/entrypoints/utils/loginState.ts";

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
        // Element children only: a leaf card title with its own text node reads.
        const children = (leaf as unknown as { children?: unknown[] }).children ?? [];
        if (children.length === 0 && ownText(leaf as ReturnType<QueryRoot["querySelector"]>).toLowerCase() === target) return true;
    }
    return false;
}

function hasExactAny(card: QueryRoot, expected: readonly string[]): boolean {
    return expected.some((text) => hasExactText(card, text));
}

const OWNED_LABELS = ["you own this asset", "purchased", "purchased seat(s)"];

// One listing card: the product link inside it is the identity.
export type UnityCard = {
    id: string;
    title: string;
    game: FreeGame;
};

function cardsOf(root: QueryRoot): QueryRoot[] {
    const links = (root as unknown as { querySelectorAll(selector: string): QueryRoot[] })
        .querySelectorAll('a[data-test="product-card-name"][href*="/packages/"]');
    const cards: QueryRoot[] = [];
    const seen = new Set<QueryRoot>();
    for (const link of links) {
        const closest = (link as unknown as { closest?(selector: string): QueryRoot | null }).closest?.("li");
        const card = closest ?? link;
        if (!seen.has(card)) {
            seen.add(card);
            cards.push(card);
        }
    }
    return cards;
}

export function parseUnityFreeCards(root: QueryRoot): UnityCard[] {
    const results: UnityCard[] = [];
    for (const card of cardsOf(root)) {
        // Only a card whose whole price reads "Free" counts; a substring check would take
        // "Free shipping" style noise with it.
        if (!hasExactText(card, "free")) continue;
        if (hasExactAny(card, OWNED_LABELS)) continue;

        const links = (card as unknown as { querySelectorAll(selector: string): QueryRoot[] })
            .querySelectorAll('a[href*="/packages/"]');
        let id: string | null = null;
        let title = "";
        for (const link of links) {
            const href = (link as unknown as { getAttribute(name: string): string | null }).getAttribute("href") ?? "";
            id = unityAssetId(href);
            if (id) {
                title = title || ownText(link);
                break;
            }
        }
        if (!id) continue;
        if (!title) title = ownText(card.querySelector('a[data-test="product-card-name"]')) || `Unity asset ${id}`;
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

// Background use: SSR HTML carries the cards.
export async function fetchUnityFreeAssets(fetchImpl: typeof fetch = fetch): Promise<FreeGame[]> {
    const response = assertStoreOk(await fetchImpl(UNITY_TOP_FREE_URL, { credentials: "include" }), "Unity's top-free page");
    const html = await response.text();
    const cards = parseUnityFreeCards(parse(html));
    return cards.map((card) => card.game);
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
