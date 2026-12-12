AI ROUTER COMPANION - Windows

1. Extract the ZIP. If Windows blocks the scripts, verify the files and unblock the ZIP in Properties before extracting.
2. Double-click install-companion.bat. No administrator access required.
3. Open Claude Desktop. Companion checks for Claude.exe every 2 seconds,
   starts the existing Router if needed, then opens the dashboard in the
   default browser and a small always-on-top status window.
4. Right-click the system tray icon to open dashboard, mute notifications or exit.
5. To remove automatic startup, run uninstall-companion.bat and exit the tray app.
   Installed files remain in %LOCALAPPDATA%\AI-Router-Companion.

Provider notifications require integration with the existing router source.
The package includes router-events.mjs, a dependency-free event emitter.
In the shared router core, import it using the following example:

import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
const { routerEvent } = await import(pathToFileURL(join(process.env.LOCALAPPDATA, 'AI-Router-Companion', 'router-events.mjs')).href);

Call routerEvent('start', providerName, modelName) when the adapter actually starts;
call routerEvent('complete', providerName, modelName) on successful completion;
call routerEvent('error', providerName, modelName) on failure;
call routerEvent('fallback', nextProviderName, nextModelName) on real fallback.
Wrap event emission in try/catch so notification failures never interrupt routing.
Do not emit Claude Main unless actual use is verified. No prompt or API key is logged.

Limitations: Claude Desktop requests that bypass MCP are not observable here.
This tool cannot force Claude Desktop routing or measure native quota.
The router source was not available during development, so the event hook is
not automatically inserted. Windows GUI behavior has not been tested.
The existing start.bat may itself open a dashboard; if so disable its popup
in the existing router configuration to avoid duplicated windows.
If Claude uses a different process name, edit companion.ps1 accordingly.
