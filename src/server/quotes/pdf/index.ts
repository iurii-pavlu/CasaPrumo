/**
 * Client quote PDF (B-16, docs/BACKEND.md §4.2, §10): react-pdf in PT-BR from
 * the stored quote, kept in the S3 file storage, opened by the client through
 * a signed link valid until the quote's validity date.
 */
export {
  COMPANY_LEGAL_KEY,
  defaultCompanyFacts,
  quotePdfData,
  type CompanyFacts,
  type QuotePdfData,
} from "./data";
export { quoteLinkKey, quotePdfLink, signQuotePdfToken, verifyQuotePdfToken } from "./link";
export { quotePdfFileName, renderQuotePdf } from "./render";
export {
  draftPdfValidUntil,
  endOfLocalDay,
  issueQuotePdf,
  openClientQuotePdf,
  QUOTE_PDF_MIME,
  type IssuedQuotePdf,
  type QuotePdfDeps,
} from "./service";
