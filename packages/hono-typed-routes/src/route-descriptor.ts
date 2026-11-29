import type { ContentfulStatusCode } from "hono/utils/http-status";
import type { ZodType } from "zod";
import type * as z from "zod";
import type { EmptyInput, Endpoint } from "./endpoint.js";

export type RouteMethod = "get" | "post" | "patch" | "delete" | "put";

export type RouteResponseFormat = "json" | "text" | "binary";

export interface RouteResponseDescriptor<
  Output,
  Status extends ContentfulStatusCode,
  Format extends RouteResponseFormat,
> {
  status: Status;
  format: Format;
  readonly output?: Output;
}

export interface NoRouteRequest<Input> {
  source: "none";
  readonly input?: Input;
  readonly parsedInput?: never;
}

export interface QueryRouteRequest<Input, ParsedInput> {
  source: "query";
  schema: ZodType;
  readonly input?: Input;
  readonly parsedInput?: ParsedInput;
}

export interface JsonRouteRequest<Input, ParsedInput> {
  source: "json";
  schema: ZodType;
  readonly input?: Input;
  readonly parsedInput?: ParsedInput;
}

export interface FormRouteRequest<Input> {
  source: "form";
  readonly input?: Input;
  readonly parsedInput?: never;
}

export type RouteRequestDescriptor<Input, ParsedInput> =
  | NoRouteRequest<Input>
  | QueryRouteRequest<Input, ParsedInput>
  | JsonRouteRequest<Input, ParsedInput>
  | FormRouteRequest<Input>;

export type AnyRouteRequestDescriptor = RouteRequestDescriptor<any, any>;

export type AnyRouteResponseDescriptor = RouteResponseDescriptor<
  any,
  ContentfulStatusCode,
  RouteResponseFormat
>;

export type RouteResponseDefinition =
  | AnyRouteResponseDescriptor
  | readonly AnyRouteResponseDescriptor[];

export interface RouteDefinition<
  Path extends string = string,
  Method extends RouteMethod = RouteMethod,
  Request extends AnyRouteRequestDescriptor = AnyRouteRequestDescriptor,
  Response extends RouteResponseDefinition = RouteResponseDefinition,
> {
  path: Path;
  method: Method;
  request: Request;
  response: Response;
}

export type RouteRequestInput<Request> = Request extends {
  readonly input?: infer Input;
}
  ? Input
  : never;

export type RouteParsedInput<Request> = Request extends {
  readonly parsedInput?: infer ParsedInput;
}
  ? ParsedInput
  : never;

export type EndpointFromRouteResponse<Input, Response> =
  Response extends readonly AnyRouteResponseDescriptor[]
    ? {
        [Index in keyof Response]: EndpointFromRouteResponse<
          Input,
          Response[Index]
        >;
      }[number]
    : Response extends RouteResponseDescriptor<
          infer Output,
          infer Status,
          infer Format
        >
      ? Endpoint<Input, Output, Status, Format>
      : never;

type StripParamConstraint<Param extends string> =
  Param extends `${infer Name}{${string}}`
    ? Name
    : Param extends `${infer Name}?`
      ? Name
      : Param;

type ExtractPathParamNames<Path extends string> =
  Path extends `${string}/:${infer Param}/${infer Rest}`
    ? StripParamConstraint<Param> | ExtractPathParamNames<`/${Rest}`>
    : Path extends `${string}/:${infer Param}`
      ? StripParamConstraint<Param>
      : never;

export type PathParamInput<Path extends string> = [
  ExtractPathParamNames<Path>,
] extends [never]
  ? EmptyInput
  : { param: { [Key in ExtractPathParamNames<Path>]: string } };

type MergeRouteInput<PathInput, RequestInput> = [keyof PathInput] extends [
  never,
]
  ? RequestInput
  : [keyof RequestInput] extends [never]
    ? PathInput
    : RequestInput extends { param: any }
      ? RequestInput
      : PathInput & RequestInput;

export type EndpointFromRouteDescriptor<Descriptor> =
  Descriptor extends RouteDefinition<
    infer Path,
    any,
    infer Request,
    infer Response
  >
    ? EndpointFromRouteResponse<
        MergeRouteInput<PathParamInput<Path>, RouteRequestInput<Request>>,
        Response
      >
    : never;

export type MethodKeyFromRouteMethod<Method extends RouteMethod> =
  Method extends "delete" ? "$delete" : `$${Method}`;

export type RouteDescriptorsIn<Value> = Value extends RouteDefinition
  ? Value
  : Value extends object
    ? { [Key in keyof Value]: RouteDescriptorsIn<Value[Key]> }[keyof Value]
    : never;

type RouteDescriptorUnion<Descriptors> = Extract<
  RouteDescriptorsIn<Descriptors>,
  RouteDefinition
>;

type RoutePath<Descriptor> =
  Descriptor extends RouteDefinition<infer Path, any, any, any> ? Path : never;

export type ApiSchemaFromRouteUnion<Routes extends RouteDefinition> = {
  [Path in RoutePath<Routes>]: {
    [
      Descriptor in Routes as Descriptor extends RouteDefinition<
        Path,
        infer Method,
        any,
        any
      >
        ? MethodKeyFromRouteMethod<Method>
        : never
    ]: EndpointFromRouteDescriptor<Descriptor>;
  };
};

export type ApiSchemaFromRouteDescriptors<Descriptors> =
  ApiSchemaFromRouteUnion<RouteDescriptorUnion<Descriptors>>;

export interface RouteResponseOptions<Status extends ContentfulStatusCode> {
  status: Status;
}

export function jsonResponse<Output>(
  options: RouteResponseOptions<201>,
): RouteResponseDescriptor<Output, 201, "json">;
export function jsonResponse<Output>(
  options: RouteResponseOptions<404>,
): RouteResponseDescriptor<Output, 404, "json">;
export function jsonResponse<Output>(
  options: RouteResponseOptions<409>,
): RouteResponseDescriptor<Output, 409, "json">;
export function jsonResponse<Output>(
  options?: undefined,
): RouteResponseDescriptor<Output, 200, "json">;
export function jsonResponse<Output, const Status extends ContentfulStatusCode>(
  options: RouteResponseOptions<Status>,
): RouteResponseDescriptor<Output, Status, "json">;
export function jsonResponse<Output, const Status extends ContentfulStatusCode>(
  options?: RouteResponseOptions<Status>,
): RouteResponseDescriptor<Output, 200 | Status, "json"> {
  const status = options && "status" in options ? options.status : 200;

  return {
    status,
    format: "json",
  };
}

export function binaryResponse<Output>(): RouteResponseDescriptor<
  Output,
  200,
  "binary"
> {
  return { status: 200, format: "binary" };
}

export function textResponse<Output>(): RouteResponseDescriptor<
  Output,
  200,
  "text"
> {
  return { status: 200, format: "text" };
}

export function noRequest<Input = EmptyInput>(): NoRouteRequest<Input> {
  return { source: "none" };
}

export function queryRequest<Schema extends ZodType>(
  schema: Schema,
): QueryRouteRequest<{ query: z.input<Schema> }, z.output<Schema>>;
export function queryRequest<
  InputPrefix,
  QueryInput,
  Schema extends ZodType = ZodType<QueryInput>,
>(
  schema: Schema,
): QueryRouteRequest<InputPrefix & { query: QueryInput }, z.output<Schema>>;
export function queryRequest(schema: ZodType): QueryRouteRequest<any, any> {
  return { source: "query", schema };
}

export function optionalQueryRequest<Schema extends ZodType>(
  schema: Schema,
): QueryRouteRequest<{ query?: z.input<Schema> }, z.output<Schema>>;
export function optionalQueryRequest<
  InputPrefix,
  QueryInput,
  Schema extends ZodType = ZodType<QueryInput>,
>(
  schema: Schema,
): QueryRouteRequest<InputPrefix & { query?: QueryInput }, z.output<Schema>>;
export function optionalQueryRequest(
  schema: ZodType,
): QueryRouteRequest<any, any> {
  return { source: "query", schema };
}

export function jsonRequest<Schema extends ZodType>(
  schema: Schema,
): JsonRouteRequest<{ json: z.input<Schema> }, z.output<Schema>>;
export function jsonRequest<
  InputPrefix,
  BodyInput,
  Schema extends ZodType = ZodType<BodyInput>,
>(
  schema: Schema,
): JsonRouteRequest<InputPrefix & { json: BodyInput }, z.output<Schema>>;
export function jsonRequest(schema: ZodType): JsonRouteRequest<any, any> {
  return { source: "json", schema };
}

export function formRequest<FormInput>(): FormRouteRequest<{
  form: FormInput;
}>;
export function formRequest<InputPrefix, FormInput>(): FormRouteRequest<
  InputPrefix & { form: FormInput }
>;
export function formRequest(): FormRouteRequest<any> {
  return { source: "form" };
}

export function defineRoute<
  const Path extends string,
  const Method extends RouteMethod,
  const Request extends AnyRouteRequestDescriptor,
  const Response extends RouteResponseDefinition,
>(
  definition: RouteDefinition<Path, Method, Request, Response>,
): RouteDefinition<Path, Method, Request, Response> {
  return definition;
}

function createMethodRoute<const Method extends RouteMethod>(method: Method) {
  function route<
    const Path extends string,
    const Response extends RouteResponseDefinition,
  >(
    path: Path,
    response: Response,
  ): RouteDefinition<Path, Method, NoRouteRequest<EmptyInput>, Response>;
  function route<
    const Path extends string,
    const Request extends AnyRouteRequestDescriptor,
    const Response extends RouteResponseDefinition,
  >(
    path: Path,
    request: Request,
    response: Response,
  ): RouteDefinition<Path, Method, Request, Response>;
  function route(
    path: string,
    requestOrResponse: AnyRouteRequestDescriptor | RouteResponseDefinition,
    maybeResponse?: RouteResponseDefinition,
  ): RouteDefinition<string, Method, any, any> {
    if (maybeResponse !== undefined) {
      return {
        path,
        method,
        request: requestOrResponse as AnyRouteRequestDescriptor,
        response: maybeResponse,
      };
    }

    return {
      path,
      method,
      request: noRequest(),
      response: requestOrResponse as RouteResponseDefinition,
    };
  }

  return route;
}

export const getRoute = createMethodRoute("get");

export const postRoute = createMethodRoute("post");

export const patchRoute = createMethodRoute("patch");

export const deleteRoute = createMethodRoute("delete");
