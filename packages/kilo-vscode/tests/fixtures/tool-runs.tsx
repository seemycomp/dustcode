import { render } from "solid-js/web"
import { StoryProviders } from "../../webview-ui/src/stories/StoryProviders"
import { SessionProvider, useSession } from "../../webview-ui/src/context/session"
import { getVSCodeAPI } from "../../webview-ui/src/context/vscode"
import { TaskHeader } from "../../webview-ui/src/components/chat/TaskHeader"
import { MessageList } from "../../webview-ui/src/components/chat/MessageList"
import { post } from "../../webview-ui/src/utils/webview-message"
import "@kilocode/kilo-ui/styles"
import "../../webview-ui/src/styles/chat.css"

getVSCodeAPI().postMessage = (message) => {
  if (message.type !== "copyToClipboard") return
  document.body.dataset.copied = message.text
  post({ type: "clipboardWriteResult", id: message.id, ok: true })
}

function Transcript() {
  useSession().setCurrentSessionID("s")
  return (
    <>
      <TaskHeader />
      <MessageList />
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
