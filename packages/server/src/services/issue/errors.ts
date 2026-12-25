/**
 * Domain errors for the Issue / Task / Worker model.
 *
 * The HTTP layer maps `statusCode` + `code` straight to the JSON response so
 * the `mw` CLI can print `error: <code>: <message>` and exit non-zero.
 */
export class IssueError extends Error {
  readonly code: string;
  readonly statusCode: number;

  constructor(statusCode: number, code: string, message: string) {
    super(message);
    this.name = "IssueError";
    this.code = code;
    this.statusCode = statusCode;
  }
}

export function isIssueError(err: unknown): err is IssueError {
  return err instanceof IssueError;
}

export function invalid(message: string, code = "invalid"): IssueError {
  return new IssueError(400, code, message);
}

export function notFound(what = "issue"): IssueError {
  return new IssueError(404, "not_found", `${what} not found`);
}

export function conflict(message: string, code = "conflict"): IssueError {
  return new IssueError(409, code, message);
}

export function invalidState(message: string, code = "invalid_state"): IssueError {
  return new IssueError(409, code, message);
}
