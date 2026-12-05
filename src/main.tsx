import { StrictMode } from "react"
import { createRoot } from "react-dom/client"
import App from "./App"
import { CrashBoundary } from "./app/CrashBoundary.tsx"
import "./styles/tokens.css"
import "./styles/base.css"
import "./styles/components.css"
import "./styles/app.css"
import "./styles/sitmap.css"
import "./styles/views.css"
import "./styles/dossier.css"
import "./styles/responsive.css"

const root = document.getElementById("root")
if (!root) throw new Error("缺少 #root 挂载点")

createRoot(root).render(
  <StrictMode>
    <CrashBoundary>
      <App />
    </CrashBoundary>
  </StrictMode>,
)
