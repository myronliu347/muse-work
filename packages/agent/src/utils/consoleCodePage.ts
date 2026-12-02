/**
 * Put the console code page at UTF-8 in front of a Windows bash command.
 *
 * The shell's output is decoded as UTF-8 exactly once on the receive side (no
 * GBK guessing: a chunk boundary inside a multi-byte character used to flip the
 * whole stream), so the source has to be UTF-8 too. `chcp.com` prints "Active
 * code page: 65001", so its output is discarded; the separator is `;` rather
 * than `&&` so a shell that cannot find it still runs the command.
 *
 * The switch goes in front of the whole command string, not inside the eval
 * body: the bytes the model wrote stay exactly as written, and the switch
 * cannot be reached by the command's own exit status.
 */
export function withConsoleCodePage(command: string): string {
  return process.platform === "win32"
    ? `${consoleCodePagePrologue()}; ${command}`
    : command;
}

/** `<resolved chcp.com> 65001`, output discarded. */
export function consoleCodePagePrologue(): string {
  return `${resolveChcpCommand()} 65001 >/dev/null 2>&1`;
}

/**
 * `chcp.com` resolved to an absolute path, or the bare name as a last resort.
 * Letting PATH find it would let an earlier `chcp.com` run in place of the
 * system one; Git Bash needs forward slashes because backslashes are escapes.
 *
 * The path is validated before use; anything unexpected (no SYSTEMROOT, a space
 * inside it) falls back to the bare name — a switch through PATH still beats
 * one that never runs.
 */
const CHCP_SAFE_PATH = /^[A-Za-z]:\/[^"%!^&<>|()\s\r\n\0]*$/;

function resolveChcpCommand(): string {
  const root = [
    process.env.SystemRoot,
    process.env.SYSTEMROOT,
    process.env.windir,
  ].find((value) => value);
  if (!root) return "chcp.com";
  const normalized = root.replace(/[\\/]+$/, "").replace(/\\/g, "/");
  const candidate = `${normalized}/System32/chcp.com`;
  return CHCP_SAFE_PATH.test(candidate) ? candidate : "chcp.com";
}
