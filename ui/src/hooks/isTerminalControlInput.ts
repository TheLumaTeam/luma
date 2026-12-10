import { isOscReply } from "../terminalBackground";

/**
 * Ignore terminal reports that Ink may pass to useInput, sometimes after
 * stripping the ESC. Bracketed reports (mouse, cursor position) are
 * unmistakable without it, but a bare `O` plus one character is just text
 * ("OK" pasted), so a key report of that shape must still carry its ESC.
 */
export function isTerminalControlInput(input: string): boolean {
  return (
    isOscReply(input) ||
    /^(?:\u001B)?(?:\[<\d+;\d+;\d+[Mm]|\[\d+;\d+R|\][^\u0007]+(?:\u0007|\u001B\\))$/.test(input) ||
    /^\u001BO[ -~]$/.test(input)
  );
}
