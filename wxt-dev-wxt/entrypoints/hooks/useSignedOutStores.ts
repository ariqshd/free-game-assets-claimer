import { useStorageValue } from "@/entrypoints/hooks/useStorage.ts";
import { useOptionalAccess } from "@/entrypoints/hooks/useOptionalAccess.ts";
import { Platforms } from "@/entrypoints/enums/platforms.ts";
import { LOGIN_STATE_KEYS, LoginState } from "@/entrypoints/utils/loginState.ts";
import { enabledStores, signedOutStores } from "@/entrypoints/utils/platformToggles.ts";

// Live: a store page can record a sign-in while the popup is open.
export function useSignedOutStores(): Platforms[] {
    const steamCheck = useStorageValue<boolean>("steamCheck");
    const epicCheck = useStorageValue<boolean>("epicCheck");
    const gogCheck = useStorageValue<boolean>("gogCheck");
    const indieGalaCheck = useStorageValue<boolean>("indieGalaCheck");
    const primeGamingCheck = useStorageValue<boolean>("primeGamingCheck");
    const fabCheck = useStorageValue<boolean>("fabCheck");
    const unityCheck = useStorageValue<boolean>("unityCheck");
    const {granted} = useOptionalAccess();
    const loginStates: Record<Platforms, LoginState> = {
        [Platforms.Steam]: useStorageValue<LoginState>(LOGIN_STATE_KEYS[Platforms.Steam]),
        [Platforms.Epic]: useStorageValue<LoginState>(LOGIN_STATE_KEYS[Platforms.Epic]),
        [Platforms.GOG]: useStorageValue<LoginState>(LOGIN_STATE_KEYS[Platforms.GOG]),
        [Platforms.IndieGala]: useStorageValue<LoginState>(LOGIN_STATE_KEYS[Platforms.IndieGala]),
        [Platforms.PrimeGaming]: useStorageValue<LoginState>(LOGIN_STATE_KEYS[Platforms.PrimeGaming]),
        [Platforms.Fab]: useStorageValue<LoginState>(LOGIN_STATE_KEYS[Platforms.Fab]),
        [Platforms.Unity]: useStorageValue<LoginState>(LOGIN_STATE_KEYS[Platforms.Unity]),
    };
    const enabled = enabledStores({steamCheck, epicCheck, gogCheck, indieGalaCheck, primeGamingCheck, fabCheck, unityCheck}, granted);
    return signedOutStores(enabled, loginStates);
}
