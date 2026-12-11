// The shared template schema (@opscrew/templates): the catalog's CI and the control plane run the
// same source. It does no I/O: it takes file contents and returns results.
export {
  type Blocker,
  blockers,
  CORE_DEPLOYS,
  type CorePart,
  coreDeploys,
  type DeclaredApp,
  type DeclaredCompanion,
  type DeclaredPublicPort,
  type DeclaredVariable,
  type DeclaredVolume,
  type Generation,
  type GenerationResult,
  generate,
  type ImagePin,
} from "./generate";
export { type GenerationInputs, GenerationInputsSchema, inputsSchemaFor } from "./inputs";
export { findSecretShapes, type SecretFinding } from "./secrets";
export { type SmtpSettings, SmtpSettingsSchema, type SmtpUse, SmtpUseSchema } from "./smtp";
export {
  CAP_ADD_ALLOWLIST,
  CAP_ADD_KEPT_ON,
  type CatalogFile,
  CatalogFileSchema,
  IMAGE_PLACEHOLDER,
  SHARED_ACTIONS,
  TEMPLATE_SCHEMA_VERSION,
  type Template,
  TemplateSchema,
  type TemplateTarget,
} from "./template";
export {
  type CatalogEntry,
  type CatalogProblem,
  type CatalogResult,
  DECLARED_FILE,
  fieldName,
  validateCatalog,
} from "./validate";
