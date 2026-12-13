/**
 * Form rules: conditional visibility, whole-form validation, and the
 * publish-time configuration lint.
 *
 * Submit validates the ENTIRE definition, not just the last section an
 * applicant touched. A form that passes section-by-section and fails as a whole
 * is how somebody loses an hour of work at a deadline.
 *
 * This module is deliberately PURE: no D1, no Env, no error logging, no
 * Cloudflare types. The browser imports it directly so the applicant form
 * hides, reveals and validates fields using exactly the code the Worker will
 * use on submit -- a form the browser accepts and the server rejects is a bug
 * report from an applicant at 11pm on deadline day. Anything that needs the
 * database lives in loadForm.ts.
 */

import type { FieldDef, FieldError, StoredValue } from './fieldTypes';
import { asSubject, coerceAnswer, isStoredEmpty } from './fieldTypes';

export interface SectionDef {
  id: string;
  section_key: string;
  title: string;
  description: string | null;
  sort_order: number;
  fields: FieldDef[];
}

export interface FormDefinition {
  id: string;
  program_id: string;
  /**
   * Null on a report form.
   *
   * The schema has said so since 0003 ("an application form must belong to a
   * stage; a report form must not") and this type said `string` anyway,
   * because until report forms existed nothing had ever loaded one.
   */
  stage_id: string | null;
  kind: 'application' | 'report';
  name: string;
  version: number;
  status: 'draft' | 'published' | 'retired';
  sections: SectionDef[];
}

function parseJson<T>(raw: string | null, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    // Malformed configuration must not take down an applicant's form. Fall back
    // to the permissive default and let the definition-lint surface it.
    return fallback;
  }
}

export function allFields(def: FormDefinition): FieldDef[] {
  return def.sections.flatMap((s) => s.fields);
}

/**
 * Is a conditional field currently visible?
 *
 * A hidden field is never required and its answer is discarded — otherwise an
 * applicant who selects "Other", types a detail, then changes their mind, ships
 * a stale answer that contradicts their selection.
 */
export function isFieldVisible(
  field: FieldDef,
  answersByFieldId: ReadonlyMap<string, StoredValue>,
  fieldsById: ReadonlyMap<string, FieldDef>,
  visiting: Set<string> = new Set(),
): boolean {
  if (!field.conditional_on_field_id) return true;

  // A conditional cycle (A depends on B depends on A) previously recursed until
  // the stack blew, turning every load and every save of that form into a 500.
  // lintFormDefinition catches cycles at publish, but a draft can be edited into
  // one, so the runtime has to survive it. Fail open, matching the dangling-
  // parent policy below.
  if (visiting.has(field.id)) return true;
  visiting.add(field.id);

  const parent = fieldsById.get(field.conditional_on_field_id);
  if (!parent) return true; // dangling condition: fail open, never hide a field forever

  // A conditional field nested under a hidden parent is itself hidden.
  if (!isFieldVisible(parent, answersByFieldId, fieldsById, visiting)) return false;

  const stored = answersByFieldId.get(parent.id);
  if (!stored) return false;

  const expected = field.conditional_value;
  if (expected === null) return true;

  if (parent.field_type === 'multi_select') {
    const selected = parseJson<string[]>(stored.value_json, []);
    return selected.includes(expected);
  }
  if (parent.field_type === 'checkbox_attestation' || parent.field_type === 'consent_checkbox') {
    return String(stored.value_int ?? 0) === expected;
  }
  return (stored.value_text ?? '') === expected;
}

export interface ValidationOutcome {
  errors: FieldError[];
  /** Coerced answers keyed by field id, for fields that are visible. */
  answers: Map<string, StoredValue>;
  /** Fields that were hidden and whose answers should be cleared. */
  hiddenFieldIds: string[];
}

/**
 * Validate a whole submission against a form definition.
 *
 * `raw` is keyed by field_key, which is what a form posts. Errors come back as
 * a list with field keys attached so the review screen can list them at the top
 * with anchors, in plain language, per the submission flow.
 *
 * Two passes are needed: coerce everything first, because visibility of a
 * conditional field depends on the coerced value of its parent.
 */
export function validateSubmission(
  def: FormDefinition,
  raw: Record<string, unknown>,
  opts: {
    partial?: boolean;
    /**
     * Answers already stored for this application, keyed by field id.
     *
     * Required for correct autosave. Visibility of a conditional field depends
     * on its PARENT's value, and an autosave posts one section. Without the
     * stored answers, a parent that simply was not in this request looks
     * unanswered, its children look hidden, and their saved answers get
     * cleared -- destroying work the applicant already did, from the act of
     * saving a different section.
     */
    existingAnswers?: ReadonlyMap<string, StoredValue>;
  } = {},
): ValidationOutcome {
  const fields = allFields(def);
  const fieldsById = new Map(fields.map((f) => [f.id, f]));
  const sectionTitleById = new Map(def.sections.map((s) => [s.id, s.title]));

  const errors: FieldError[] = [];
  // Seed with what is already stored, so visibility is judged against the whole
  // application rather than against whichever section the browser just posted.
  const coerced = new Map<string, StoredValue>(opts.existingAnswers ?? []);
  const emptyByFieldId = new Map<string, boolean>();
  const presentInRequest = new Set<string>();

  // Pass 1 — coerce and type-validate every provided answer.
  for (const field of fields) {
    const rawValue = Object.prototype.hasOwnProperty.call(raw, field.field_key)
      ? raw[field.field_key]
      : undefined;

    if (rawValue === undefined) {
      // Not posted. A STORED answer stands -- but only if it is actually an
      // answer. Testing `coerced.has(field.id)` treated the existence of a row
      // as proof of an answer, and a blanked field leaves an all-NULL row
      // behind. That made every required field except the attestations
      // defeatable: blank the form, submit an empty body, and validation saw
      // thirty-three "answered" fields and passed. The application landed
      // submitted with no requested amount, no EIN and no contact email.
      emptyByFieldId.set(field.id, isStoredEmpty(coerced.get(field.id)));
      continue;
    }
    presentInRequest.add(field.id);

    const result = coerceAnswer(field, rawValue);
    if (!result.ok) {
      errors.push({
        field: field.field_key,
        section: sectionTitleById.get(field.section_id),
        message: result.message,
      });
      emptyByFieldId.set(field.id, true);
      continue;
    }
    coerced.set(field.id, result.stored);
    emptyByFieldId.set(field.id, result.empty);
  }

  // Pass 2 — visibility, required-ness, and discarding hidden answers.
  const hiddenFieldIds: string[] = [];
  const answers = new Map<string, StoredValue>();

  for (const field of fields) {
    const visible = isFieldVisible(field, coerced, fieldsById);
    if (!visible) {
      // Only clear a field whose parent actually participated in this request.
      // Otherwise a partial autosave would delete answers it never saw.
      const parentId = field.conditional_on_field_id;
      const parentWasPosted = parentId !== null && presentInRequest.has(parentId);
      if (!opts.partial || parentWasPosted) hiddenFieldIds.push(field.id);
      continue;
    }

    const stored = coerced.get(field.id);
    if (stored) answers.set(field.id, stored);

    // Autosave calls this with partial: true — a half-finished draft is not an
    // error, it is a draft. Required-ness is a submit-time concern.
    if (opts.partial) continue;

    if (!field.is_required) continue;

    const isEmpty = emptyByFieldId.get(field.id) ?? true;
    const isUncheckedAttestation =
      (field.field_type === 'checkbox_attestation' || field.field_type === 'consent_checkbox') &&
      stored?.value_int !== 1;

    if (isEmpty || isUncheckedAttestation) {
      errors.push({
        field: field.field_key,
        section: sectionTitleById.get(field.section_id),
        message: isUncheckedAttestation
          ? `You must confirm: ${field.label}`
          // A question as the subject of a sentence is quoted: "“What did
          // this grant make possible?” is required.", not "...possible? is
          // required.". The per-type checks in fieldTypes.ts did this from
          // 2026-12; this, the most common message of all, did not.
          : `${asSubject(field.label)} is required.`,
      });
    }
  }

  return { errors, answers, hiddenFieldIds };
}

/**
 * Configuration lint for a form definition, run before publish.
 *
 * Catches the mistakes that only show up when a real applicant hits the form:
 * a conditional pointing at a field that does not exist, a select with no
 * options, an "other, please specify" with nothing to trigger it.
 */
export function lintFormDefinition(def: FormDefinition): string[] {
  const problems: string[] = [];
  const fields = allFields(def);

  const byId = new Map(fields.map((f) => [f.id, f]));
  const keys = new Set<string>();

  if (def.sections.length === 0) problems.push('The form has no sections.');

  for (const field of fields) {
    if (keys.has(field.field_key)) {
      problems.push(`Duplicate field key "${field.field_key}".`);
    }
    keys.add(field.field_key);

    if ((field.field_type === 'select' || field.field_type === 'multi_select') &&
        field.options.length === 0) {
      problems.push(`"${field.label}" is a choice field with no options.`);
    }

    if (field.conditional_on_field_id) {
      const parent = byId.get(field.conditional_on_field_id);
      if (!parent) {
        problems.push(`"${field.label}" depends on a field that is not in this form.`);
      } else if (
        (parent.field_type === 'select' || parent.field_type === 'multi_select') &&
        field.conditional_value !== null &&
        !parent.options.some((o) => o.value === field.conditional_value)
      ) {
        problems.push(
          `"${field.label}" is revealed by a value ("${field.conditional_value}") that "${parent.label}" does not offer.`,
        );
      }
      // Detect a cycle: a conditional chain that can never resolve.
      const seen = new Set<string>([field.id]);
      let cursor: FieldDef | undefined = parent;
      while (cursor) {
        if (seen.has(cursor.id)) {
          problems.push(`"${field.label}" is part of a circular conditional chain.`);
          break;
        }
        seen.add(cursor.id);
        cursor = cursor.conditional_on_field_id ? byId.get(cursor.conditional_on_field_id) : undefined;
      }
    }

    if (field.field_type === 'other_specify' && !field.conditional_on_field_id) {
      problems.push(`"${field.label}" is an "other, please specify" field with no trigger.`);
    }
  }

  return problems;
}
