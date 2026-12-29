import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import { Toaster } from "./toast";
import { DialogHost } from "./dialog";
import { TooltipProvider } from "@/components/ui/tooltip";
import "./styles.css";

// The built HTML starts this earlier. In development start it alongside the first React render.
if (/^\/f\/[\w-]+\/?$/.test(location.pathname)) void import("./file-opening").catch(() => {});

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <TooltipProvider delayDuration={350}>
    <App />
    <Toaster />
    <DialogHost />
    </TooltipProvider>
  </StrictMode>,
);
