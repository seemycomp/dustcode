import { render } from "solid-js/web"
import { StoryProviders } from "../../webview-ui/src/stories/StoryProviders"
import { SessionProvider, useSession } from "../../webview-ui/src/context/session"
import { getVSCodeAPI } from "../../webview-ui/src/context/vscode"
import { MessageList } from "../../webview-ui/src/components/chat/MessageList"
import { TaskHeader } from "../../webview-ui/src/components/chat/TaskHeader"
import { post } from "../../webview-ui/src/utils/webview-message"
import "../../webview-ui/src/styles/chat.css"

const requests: string[] = []
getVSCodeAPI().postMessage = (message) => {
  if (message.type !== "loadMessages" || message.mode !== "prepend") return
  requests.push(`${message.sessionID}:${message.before}`)
  document.body.dataset.requests = requests.join(",")
}
window.addEventListener("fixtureReply", (event) => post((event as CustomEvent).detail))

function Transcript() {
  const session = useSession()
  session.setCurrentSessionID("a")
  return (
    <>
      <button onClick={() => session.selectSession("b")}>Switch session</button>
      <TaskHeader />
      <MessageList readonly />
    </>
  )
}

render(
  () => (
    <StoryProviders config={{}}>
      <SessionProvider>
        <Transcript />
      </SessionProvider>
    </StoryProviders>
  ),
  document.body,
)
post({ type: "connectionState", state: "connected" })
