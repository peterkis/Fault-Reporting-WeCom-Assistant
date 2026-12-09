export class WorkbenchError extends Error {
  declare code: string;
  declare status: number;
  constructor(code: string, status = 400) {
    super(code);
    this.name = 'WorkbenchError';
    this.code = code;
    this.status = status;
  }
}
