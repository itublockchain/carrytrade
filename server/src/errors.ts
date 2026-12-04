/** A request the caller can fix. Answered with 400 and the message. */
export class BadRequest extends Error {
  readonly status = 400;
}

/** Wrong or missing admin token, or admin endpoints are closed. */
export class Forbidden extends Error {
  readonly status = 403;
}

export class NotFound extends Error {
  readonly status = 404;
}

/** The server cannot do this right now, for example no liquidator key is configured. */
export class Unavailable extends Error {
  readonly status = 503;
}
