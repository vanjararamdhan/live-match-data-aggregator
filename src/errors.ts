// Throw this from a route or service to send a specific status code to the client.
export class HttpError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}
