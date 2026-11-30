import { render } from "solid-js/web"
import { ToolRegistry } from "@kilocode/kilo-ui/message-part"
import { DataProvider } from "@kilocode/kilo-ui/context/data"
import { ShellRollingResults } from "../../../kilo-ui/src/components/shell-rolling-results"
import { PermissionCommand } from "../../webview-ui/src/components/chat/PermissionCommand"
import { LanguageProvider } from "../../webview-ui/src/context/language"
import { getVSCodeAPI, VSCodeProvider } from "../../webview-ui/src/context/vscode"
import "../../../kilo-ui/src/components/message-part.css"

const params = new URLSearchParams(location.search)
const command = params.get("command")!
const output = params.get("output")!
const state = {
  status: "completed" as const,
  input: { command },
  output,
  metadata: {},
  title: "",
  time: { start: 0, end: 1 },
}
const Bash = ToolRegistry.render("bash")!

// A Remote webview has a host clipboard, not necessarily a browser clipboard.
Object.defineProperty(navigator, "clipboard", { value: undefined })
getVSCodeAPI().postMessage = (message) => {
  if (message.type === "copyToClipboard") document.body.dataset.request = JSON.stringify(message)
}

render(
  () => (
    <VSCodeProvider>
      <LanguageProvider>
        <DataProvider directory="/" data={{ session: [], session_status: {}, session_diff: {}, message: {}, part: {} }}>
          <Bash tool="bash" {...state} />
          <ShellRollingResults
            part={{ type: "tool", tool: "bash", sessionID: "s", messageID: "m", id: "p", callID: "c", state }}
            animate={false}
          />
          <PermissionCommand command={command} plain />
        </DataProvider>
      </LanguageProvider>
    </VSCodeProvider>
  ),
  document.body,
)
