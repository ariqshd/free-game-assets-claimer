import Checkbox from "@/entrypoints/components/Checkbox.tsx";
import LoginStatus from "@/entrypoints/components/LoginStatus.tsx";
import HealthStatus from "@/entrypoints/components/HealthStatus.tsx";
import { useStorage, useStorageValue } from "@/entrypoints/hooks/useStorage.ts";
import { useOptionalAccess } from "@/entrypoints/hooks/useOptionalAccess.ts";
import { LOGIN_STATE_KEYS, LoginState } from "@/entrypoints/utils/loginState.ts";
import { Platforms } from "@/entrypoints/enums/platforms.ts";
import { FAB_LOGIN_URL } from "@/entrypoints/utils/loginUrls.ts";

function FabSettings() {
    const [fabCheck, setFabCheck] = useStorage<boolean>("fabCheck", false);
    // Live and read-only: a store visit can record it while the popup is open.
    const fabLoggedIn = useStorageValue<LoginState>(LOGIN_STATE_KEYS[Platforms.Fab]);
    const access = useOptionalAccess();
    const isFabOn = access.isOn("fabCheck", fabCheck);

    return (
        <div className="platform-group">
            <Checkbox isName name="Fab" checked={isFabOn} onChange={e => access.setWithAccess("fabCheck", e.target.checked, setFabCheck)}
                      trailing={isFabOn && <><HealthStatus platform={Platforms.Fab}/><LoginStatus state={fabLoggedIn} loginUrl={FAB_LOGIN_URL} platform={Platforms.Fab}/></>}/>
        </div>
    );
}

export default FabSettings;
