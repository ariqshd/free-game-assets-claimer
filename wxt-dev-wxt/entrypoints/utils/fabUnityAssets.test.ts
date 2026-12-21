// @vitest-environment node
import { describe, expect, it } from "vitest";
import { parse } from "node-html-parser";
import { parseFreeBlade, readableFabOffer } from "@/entrypoints/utils/fabAssets.ts";
import { parseUnityFreeCards, unityAssetId } from "@/entrypoints/utils/unityAssets.ts";
import { readUnityLoginState } from "@/entrypoints/utils/loginState.ts";
import { findClaimedGame } from "@/entrypoints/utils/claimHistory.ts";
import { Platforms } from "@/entrypoints/enums/platforms.ts";

// Shapes read off the live stores (Dec 2026): Fab's blade is one JSON object whose
// top-level isLimitedFreeContent flags the whole batch; Unity's top-free page still serves
// the legacy storefront, hashed classes, "FREE" and "Add to My Assets" as text leaves.
const BLADE = {
    blockContentType: "listings",
    isLimitedFreeContent: true,
    tiles: [
        {
            title: "Sample Asset",
            listing: {
                uid: "eec3bdd5-ba7a-45a8-b15d-67462b9630f6",
                title: "Sample Asset",
                licenses: [
                    {
                        slug: "personal",
                        offerId: "f37cdd339e2540b7884b688517d3bac4",
                        priceTier: { price: 52.07, discountedPrice: 0.0, discountEndDate: "2026-12-29T14:59:00Z" },
                    },
                    {
                        slug: "professional",
                        offerId: "83243e152ccb4d4ebe2c6789eb483bee",
                        priceTier: { price: 78.10, discountedPrice: 0.0, discountEndDate: "2026-12-29T14:59:00Z" },
                    },
                ],
            },
        },
        {
            title: "Not Free",
            listing: {
                uid: "11111111-ba7a-45a8-b15d-67462b9630f6",
                title: "Paid Thing",
                licenses: [{ slug: "personal", offerId: "aaa", priceTier: { price: 10, discountedPrice: null } }],
            },
        },
    ],
};

const UNITY_HTML = `
<div class="grid">
  <div class="_2ofwm">
    <div class="card">
      <a href="/packages/tools/animation/prime-tween-252960" aria-hidden="true"></a>
      <div><a href="/packages/tools/animation/prime-tween-252960"><span>PrimeTween</span></a></div>
      <span>FREE</span><span>Add to My Assets</span>
    </div>
    <div class="card">
      <div><a href="/packages/tools/animation/paid-thing-222333"><span>Paid Thing</span></a></div>
      <span>$9.99</span>
    </div>
    <div class="card">
      <div><a href="/packages/tools/animation/owned-thing-444555"><span>Owned Thing</span></a></div>
      <span>FREE</span><span>You Own This Asset</span>
    </div>
  </div>
</div>`;

describe("parseFreeBlade", () => {
    it("takes the tiles when the blade flags the limited-time batch", () => {
        const parsed = parseFreeBlade(BLADE);
        expect(parsed.length).toBe(1);
        const { listing, offer } = parsed[0];
        expect(listing.title).toBe("Sample Asset");
        // The -100% tier: discounted to zero, so not a permanent-free offer.
        expect(offer.isPermanent).toBe(false);
        expect(offer.endsAt).toBe("2026-12-29T14:59:00Z");
    });

    it("keeps nothing when the flag is missing", () => {
        expect(parseFreeBlade({ tiles: BLADE.tiles })).toEqual([]);
    });

    it("prefers the professional license among the free offers", () => {
        const listing = BLADE.tiles[0].listing;
        expect(readableFabOffer(listing.licenses[1])?.offerId).toBe("83243e152ccb4d4ebe2c6789eb483bee");
    });
});

describe("readUnityLoginState", () => {
    it("reads the page's embedded username", () => {
        expect(readUnityLoginState('{"username":"someone","x":1}')).toBe(true);
        expect(readUnityLoginState('{"username":"","x":1}')).toBe(false);
        expect(readUnityLoginState("<html>no blob</html>")).toBeNull();
    });
});

describe("findClaimedGame", () => {
    const listed = [{ title: "Vegetation Spawner", platform: Platforms.Unity, link: "https://assetstore.unity.com/packages/package/177192", img: "" }];

    it("matches a Unity claim tab's slug address by the id both forms carry", () => {
        const claim = { platform: Platforms.Unity };
        const slugUrl = "https://assetstore.unity.com/packages/tools/terrain/vegetation-spawner-free-automatic-tree-grass-placement-177192";
        expect(findClaimedGame(listed, claim, slugUrl)?.title).toBe("Vegetation Spawner");
        expect(findClaimedGame(listed, claim, "https://assetstore.unity.com/packages/package/177192")?.title).toBe("Vegetation Spawner");
        expect(findClaimedGame(listed, claim, "https://assetstore.unity.com/packages/tools/other-thing-999999")).toBeNull();
    });
});

describe("parseUnityFreeCards", () => {
    it("reads the legacy top-free cards: free and unowned only", () => {
        const cards = parseUnityFreeCards(parse(UNITY_HTML));
        expect(cards.map((card) => card.id)).toEqual(["252960"]);
        expect(cards[0].title).toBe("PrimeTween");
        expect(cards[0].game.link).toBe("https://assetstore.unity.com/packages/package/252960");
    });

    it("reads the id from both href shapes", () => {
        expect(unityAssetId("/packages/package/118135")).toBe("118135");
        expect(unityAssetId("/packages/tools/animation/prime-tween-252960")).toBe("252960");
        expect(unityAssetId("https://assetstore.unity.com/packages/tools/x-1?y=2#z")).toBe("1");
    });
});
