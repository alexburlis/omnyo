import {
  experimental_classifyHttpErrorCategory,
  type ProviderErrorCategory,
  type ProviderErrorInfo,
} from "@omnyo/plugin-sdk/provider-bridge";
import type {
  ClaudeAssistantMessageError,
  ClaudeResultSubtype,
} from "./schemas.js";

interface BuildClaudeProviderErrorInfoArgs {
  code?: ClaudeAssistantMessageError;
  httpStatusCode?: number | null;
  resultSubtype?: string;
  apiError?: string | null;
  apiErrorType?: string | null;
  apiErrorCode?: string | null;
  detail?: string;
}

function nonEmptyString(value: string | null | undefined): string | undefined {
  const trimmed = value?.trim();

  return trimmed && trimmed.length > 0 ? trimmed : undefined;
}

function getProviderErrorCategoryFromClaudeApiFields(
  args: BuildClaudeProviderErrorInfoArgs,
): ProviderErrorCategory | null {
  const apiError = nonEmptyString(args.apiError);
  const apiErrorCode = nonEmptyString(args.apiErrorCode);
  const apiErrorType = nonEmptyString(args.apiErrorType);

  switch (apiError) {
    case "max_output_tokens":
      return "max-output-tokens";
    case "safety_monitor_blocked":
    case "dlp_request_denied":
      return "policy";
    case "stored_login_refused":
    case "oauth_refresh_store_refused":
      return "unauthorized";
    case "claude_code_version_too_old":
    case "effort_requires_thinking":
    case "advisor_incompatible":
    case "tool_history_mismatch":
    case "pdf_too_large":
    case "pdf_password_protected":
      return "bad-request";
    default:
      break;
  }

  if (apiErrorCode === "extra_usage_out_of_credits") {
    return "billing";
  }

  switch (apiErrorType) {
    case "overloaded_error":
      return "overloaded";
    case "rate_limit_error":
      return "rate-limit";
    case "authentication_error":
      return "unauthorized";
    case "billing_error":
      return "billing";
    case "invalid_request_error":
      return "bad-request";
    case "permission_error":
      return "policy";
    case "api_error":
      return "internal";
    default:
      return null;
  }
}

function getProviderErrorCategoryFromClaudeCode(
  code: ClaudeAssistantMessageError,
  httpStatusCode: number | null,
): ProviderErrorCategory {
  if (httpStatusCode === 529) {
    return "overloaded";
  }

  switch (code) {
    case "authentication_failed":
    case "oauth_org_not_allowed":
      return "unauthorized";
    case "billing_error":
      return "billing";
    case "rate_limit":
      return "rate-limit";
    case "invalid_request":
    case "model_not_found":
      return "bad-request";
    case "server_error":
      return "internal";
    case "max_output_tokens":
      return "max-output-tokens";
    case "unknown":
      return httpStatusCode !== null
        ? experimental_classifyHttpErrorCategory(httpStatusCode)
        : "unknown";
  }
}

function parseClaudeResultSubtype(
  resultSubtype: string | undefined,
): ClaudeResultSubtype | null {
  switch (resultSubtype) {
    case "success":
    case "error_during_execution":
    case "error_max_turns":
    case "error_max_budget_usd":
    case "error_max_structured_output_retries":
      return resultSubtype;
    default:
      return null;
  }
}

function getProviderErrorCategoryFromClaudeResultSubtype(
  resultSubtype: ClaudeResultSubtype,
): ProviderErrorCategory {
  switch (resultSubtype) {
    case "success":
    case "error_during_execution":
      return "unknown";
    case "error_max_turns":
      return "max-turns";
    case "error_max_budget_usd":
      return "budget-exceeded";
    case "error_max_structured_output_retries":
      return "structured-output-retries";
  }
}

function getClaudeProviderCode(
  args: BuildClaudeProviderErrorInfoArgs,
): string | null {
  const explicitCode =
    args.code ??
    nonEmptyString(args.apiErrorCode) ??
    nonEmptyString(args.apiError) ??
    nonEmptyString(args.apiErrorType);

  if (explicitCode !== undefined) {
    return explicitCode;
  }

  const resultSubtype = parseClaudeResultSubtype(args.resultSubtype);

  if (resultSubtype && resultSubtype !== "success") {
    return resultSubtype;
  }

  return null;
}

export function buildClaudeProviderErrorInfo(
  args: BuildClaudeProviderErrorInfoArgs,
): ProviderErrorInfo | null {
  const httpStatusCode = args.httpStatusCode ?? null;
  const resultSubtype = parseClaudeResultSubtype(args.resultSubtype);

  const category =
    args.code !== undefined
      ? getProviderErrorCategoryFromClaudeCode(args.code, httpStatusCode)
      : httpStatusCode === 529
        ? "overloaded"
        : (getProviderErrorCategoryFromClaudeApiFields(args) ??
          (httpStatusCode !== null
            ? experimental_classifyHttpErrorCategory(httpStatusCode)
            : resultSubtype
              ? getProviderErrorCategoryFromClaudeResultSubtype(resultSubtype)
              : "unknown"));

  const providerCode = getClaudeProviderCode(args);

  if (category === "unknown" && httpStatusCode === null) {
    const dnsErrorCode = args.detail?.match(/\b(?:ENOTFOUND|EAI_AGAIN)\b/)?.[0];

    if (dnsErrorCode !== undefined)
      return {
        category: "connection-failed",
        providerCode: dnsErrorCode,
        httpStatusCode,
      };
  }

  if (
    category === "unknown" &&
    providerCode === null &&
    httpStatusCode === null
  ) {
    return null;
  }

  return {
    category,
    providerCode,
    httpStatusCode,
  };
}
