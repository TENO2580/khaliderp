export class InventoryError extends Error {
  statusCode: number;
  code: string;

  constructor(message: string, statusCode = 400, code = 'INVENTORY_ERROR') {
    super(message);
    this.name = 'InventoryError';
    this.statusCode = statusCode;
    this.code = code;
  }
}

export class InsufficientStockError extends InventoryError {
  constructor(message: string) {
    super(message, 400, 'INSUFFICIENT_STOCK');
    this.name = 'InsufficientStockError';
  }
}

export class ConflictError extends InventoryError {
  constructor(message: string, code = 'CONFLICT') {
    super(message, 409, code);
    this.name = 'ConflictError';
  }
}

export class IdempotencyConflictError extends ConflictError {
  constructor(key: string) {
    super(`Duplicate ledger transaction blocked for idempotencyKey=${key}`, 'IDEMPOTENCY_CONFLICT');
    this.name = 'IdempotencyConflictError';
  }
}
