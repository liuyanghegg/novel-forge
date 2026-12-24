export class BadRequest extends Error {
  readonly code = 400;
  constructor(message: string) {
    super(message);
    this.name = 'BadRequest';
  }
}

export class NotFound extends Error {
  readonly code = 404;
  constructor(message: string) {
    super(message);
    this.name = 'NotFound';
  }
}

export class Unauthorized extends Error {
  readonly code = 401;
  constructor(message: string) {
    super(message);
    this.name = 'Unauthorized';
  }
}
