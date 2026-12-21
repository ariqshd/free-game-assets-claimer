import Checkbox from "@/entrypoints/components/Checkbox.tsx";
import LoginStatus from "@/entrypoints/components/LoginStatus.tsx";
import HealthStatus from "@/entrypoints/components/HealthStatus.tsx";
import { useStorage, useStorageValue } from "@/entrypoints/hooks/useStorage.ts";
import { useOptionalAccess } from "@/entrypoints/hooks/useOptionalAccess.ts";
import { LOGIN_STATE_KEYS, LoginState } from "@/entrypoints/utils/loginState.ts";
import { Platforms } from "@/entrypoints/enums/platforms.ts";
import { UNITY_LOGIN_URL } from "@/entrypoints/utils/loginUrls.ts";

function UnitySettings() {
    const [unityCheck, setUnityCheck] = useStorage<boolean>("unityCheck", false);
    // Live and read-only: a store visit can record it while the popup is open.
    const unityLoggedIn = useStorageValue<LoginState>(LOGIN_STATE_KEYS[Platforms.Unity]);
    const access = useOptionalAccess();
    const isUnityOn = access.isOn("unityCheck", unityCheck);

    return (
        <div className="platform-group">
            <Checkbox isName name="Unity Asset Store" checked={isUnityOn} onChange={e => access.setWithAccess("unityCheck", e.target.checked, setUnityCheck)}
                      trailing={isUnityOn && <><HealthStatus platform={Platforms.Unity}/><LoginStatus state={unityLoggedIn} loginUrl={UNITY_LOGIN_URL} platform={Platforms.Unity}/></>}/>
        </div>
    );
}

export default UnitySettings;
