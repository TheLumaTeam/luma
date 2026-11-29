// eslint-disable-next-line @typescript-eslint/triple-slash-reference
/// <reference path="../renderer.d.ts" />
import { createBridge } from "./index";
import { ready } from "./transport";

window.luma = createBridge();
// The renderer reads window.luma as soon as it is imported.
void ready().then(() => import("../renderer"));
