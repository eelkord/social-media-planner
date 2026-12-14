export class NotFoundError extends Error {
  constructor(what: string) {
    super(`${what} not found`);
    this.name = "NotFoundError";
  }
}

export class ReadOnlyBrandError extends Error {
  constructor(brandName: string) {
    super(
      `Brand "${brandName}" is read-only because the workspace is over its plan's brand limit. Upgrade or remove brands to resume posting and replying.`,
    );
    this.name = "ReadOnlyBrandError";
  }
}
