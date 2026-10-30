import { createRoot } from "react-dom/client";
import "./styles.css";
import "katex/dist/katex.min.css";
import { App } from "./App";

createRoot(document.getElementById("root")!).render(<App />);
