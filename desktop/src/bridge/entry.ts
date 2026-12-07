// eslint-disable-next-line @typescript-eslint/triple-slash-reference
/// <reference path="../renderer.d.ts" />
import { createBridge } from "./index";
import { ready } from "./transport";
import { installWindowControls } from "./windowControls";

window.luma = createBridge();
installWindowControls(window.luma.platform);
// The renderer reads window.luma as soon as it is imported.
void ready().then(() => import("../renderer"));
