export const ERROR_CODES = {
  UNAUTHORIZED: "UNAUTHORIZED",
  FORBIDDEN: "FORBIDDEN",
  CSRF_ORIGIN_MISMATCH: "CSRF_ORIGIN_MISMATCH",
  VALIDATION_ERROR: "VALIDATION_ERROR",
  NOT_FOUND: "NOT_FOUND",
  CONFLICT: "CONFLICT",
  RATE_LIMITED: "RATE_LIMITED",
  DIET_VIOLATION: "DIET_VIOLATION",
  ALLERGEN_VIOLATION: "ALLERGEN_VIOLATION",
  MULTIPLE_RESTAURANTS: "MULTIPLE_RESTAURANTS",
  RESTAURANT_CLOSED: "RESTAURANT_CLOSED",
  OUTSIDE_OPEN_HOURS: "OUTSIDE_OPEN_HOURS",
  EMPTY_CART: "EMPTY_CART",
  CITY_MISMATCH: "CITY_MISMATCH",
  CONSTRAINT_VIOLATION: "CONSTRAINT_VIOLATION",
  CONFIRMATION_MISSING: "CONFIRMATION_MISSING",
  CONFIRMATION_EXPIRED: "CONFIRMATION_EXPIRED",
  CONFIRMATION_USED: "CONFIRMATION_USED",
  CONFIRMATION_CANCELLED: "CONFIRMATION_CANCELLED",
  CART_CHANGED: "CART_CHANGED",
  PRICE_CHANGED: "PRICE_CHANGED",
  NEEDS_RECONFIRMATION: "NEEDS_RECONFIRMATION",
  CANNOT_CANCEL_ORDER: "CANNOT_CANCEL_ORDER",
  INTERNAL_ERROR: "INTERNAL_ERROR",
} as const;

export type ErrorCode = (typeof ERROR_CODES)[keyof typeof ERROR_CODES];

export class AppError extends Error {
  readonly code: ErrorCode;
  readonly status: number;
  readonly details?: Record<string, unknown>;

  constructor(
    code: ErrorCode,
    message: string,
    status = 400,
    details?: Record<string, unknown>
  ) {
    super(message);
    this.name = "AppError";
    this.code = code;
    this.status = status;
    this.details = details;
  }
}

export function isAppError(err: unknown): err is AppError {
  return err instanceof AppError;
}

export function toErrorPayload(err: unknown): {
  status: number;
  body: {
    error: {
      code: ErrorCode;
      message: string;
      details?: Record<string, unknown>;
    };
  };
} {
  if (isAppError(err)) {
    return {
      status: err.status,
      body: {
        error: {
          code: err.code,
          message: err.message,
          ...(err.details ? { details: err.details } : {}),
        },
      },
    };
  }
  const message =
    err instanceof Error && process.env.NODE_ENV !== "production"
      ? err.message
      : "An unexpected error occurred.";
  return {
    status: 500,
    body: {
      error: {
        code: ERROR_CODES.INTERNAL_ERROR,
        message,
      },
    },
  };
}
