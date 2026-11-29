export type { EmptyInput, Endpoint } from "./endpoint.js";

export type {
  ApiSchemaFromRouteDescriptors,
  PathParamInput,
} from "./route-descriptor.js";

export {
  binaryResponse,
  defineRoute,
  deleteRoute,
  formRequest,
  getRoute,
  jsonRequest,
  jsonResponse,
  noRequest,
  optionalQueryRequest,
  patchRoute,
  postRoute,
  queryRequest,
  textResponse,
} from "./route-descriptor.js";

export { typedRoutes } from "./typed-routes.js";
