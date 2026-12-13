/**
 * The file upload control an applicant actually uses.
 *
 * Three things it is built around, in order of how much they matter:
 *
 *   1. IT NEVER BLOCKS THE FORM. Uploading happens beside the form, not in
 *      front of it. Somebody who attaches a 7 MB audited statement on a hotel
 *      connection can carry on writing their narrative while it goes.
 *   2. FILES ARE REPLACEABLE BEFORE SUBMIT. Attaching the wrong year's
 *      financials is the single most predictable mistake on a form like this.
 *      Removing one is one click and needs no explanation.
 *   3. IT SAYS WHAT HAPPENED. A failed upload names the file and says whether
 *      trying again is worth it, because "Upload failed" next to three
 *      attachments tells nobody which one.
 */

import { useCallback, useRef, useState } from 'react';
import type { ReactElement } from 'react';
import type { FieldDef } from '../../src/lib/fieldTypes';
import { acceptAttribute } from '../../src/lib/fieldTypes';
import { formatBytes, uploadFile, UploadError, type AttachmentRef } from './uploadFile';
import { applicantApi } from './applicantApi';

interface InFlight {
  /** Local id, because two files can share a name. */
  key: string;
  filename: string;
  sizeBytes: number;
  fraction: number | null;
}

interface Props {
  field: FieldDef;
  uploadPath: string;
  value: AttachmentRef[];
  onChange: (next: AttachmentRef[]) => void;
  onBlur: () => void;
  inputProps: Record<string, unknown>;
}

export function UploadField({
  field,
  uploadPath,
  value,
  onChange,
  onBlur,
  inputProps,
}: Props): ReactElement {
  const maxFiles = field.validation?.max_files ?? 1;
  const [inFlight, setInFlight] = useState<InFlight[]>([]);
  const [failures, setFailures] = useState<{ filename: string; message: string }[]>([]);
  /** Which attached file is being opened, so its button cannot be double-fired. */
  const [opening, setOpening] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  // Read through a ref inside the async loop: `value` is captured at the start
  // and two files finishing together would each write the same stale list, so
  // the second attachment would silently replace the first.
  const latest = useRef(value);
  latest.current = value;

  const remaining = Math.max(0, maxFiles - value.length - inFlight.length);

  const start = useCallback(
    async (files: File[]) => {
      setFailures([]);
      const accepted = files.slice(0, remaining);
      if (files.length > accepted.length) {
        setFailures((f) => [
          ...f,
          {
            filename: '',
            message: `You can attach ${maxFiles} file${maxFiles === 1 ? '' : 's'} here. Remove one to add another.`,
          },
        ]);
      }

      await Promise.all(
        accepted.map(async (file) => {
          const key = `${file.name}:${file.size}:${Math.random()}`;
          setInFlight((f) => [
            ...f,
            { key, filename: file.name, sizeBytes: file.size, fraction: null },
          ]);
          try {
            const ref = await uploadFile(uploadPath, field, file, (p) => {
              setInFlight((f) =>
                f.map((x) => (x.key === key ? { ...x, fraction: p.fraction } : x)),
              );
            });
            onChange([...latest.current, ref]);
          } catch (err) {
            const message =
              err instanceof UploadError
                ? err.message
                : 'Something went wrong with that upload. Please try again.';
            setFailures((f) => [...f, { filename: file.name, message }]);
          } finally {
            setInFlight((f) => f.filter((x) => x.key !== key));
          }
        }),
      );
      // Let the same file be chosen again after a failure or a removal.
      // Without this, picking the identical file fires no change event.
      if (inputRef.current) inputRef.current.value = '';
      onBlur();
    },
    [uploadPath, field, maxFiles, onBlur, onChange, remaining],
  );

  const remove = useCallback(
    (attachmentId: string) => {
      // The attachment row on the server keeps existing, unclaimed. Submit only
      // ever attaches what the answer still references, so a removed file is
      // simply never claimed -- no delete, and nothing to get wrong.
      onChange(latest.current.filter((r) => r.attachment_id !== attachmentId));
      onBlur();
    },
    [onBlur, onChange],
  );

  /**
   * Open one attached file.
   *
   * WHY IT IS HERE AND NOT ONLY ON THE REVIEW SCREEN. "Attaching the wrong
   * year's financials is the single most predictable mistake on a form like
   * this" -- it says so at the top of this file -- and until now the only
   * thing an applicant could do about it was read a filename and hope. A
   * filename is not the document; two years of audited accounts are usually
   * called the same thing.
   *
   * The URL is used and dropped. It is a bearer token for this organization's
   * own financial statements, valid for a few minutes, and nothing here keeps
   * it in state.
   */
  const open = useCallback(async (attachmentId: string, filename: string) => {
    setOpening(attachmentId);
    setFailures((prev) => prev.filter((f) => f.filename !== filename));
    try {
      const grant = await applicantApi.downloadUrl(attachmentId);
      window.location.assign(grant.url);
    } catch (e) {
      setFailures((prev) => [
        ...prev,
        {
          filename,
          message:
            e instanceof Error && e.message
              ? e.message
              : 'That file could not be opened. It is still attached.',
        },
      ]);
    } finally {
      setOpening(null);
    }
  }, []);

  return (
    <div className="upload">
      {value.length > 0 && (
        <ul className="upload-list">
          {value.map((ref) => (
            <li key={ref.attachment_id}>
              <span className="upload-name">{ref.filename}</span>
              <button
                type="button"
                className="linklike"
                disabled={opening === ref.attachment_id}
                onClick={() => void open(ref.attachment_id, ref.filename)}
              >
                {opening === ref.attachment_id ? 'Opening…' : 'Open'}
                <span className="sr-only"> {ref.filename}</span>
              </button>
              <button
                type="button"
                className="linklike"
                onClick={() => remove(ref.attachment_id)}
              >
                Remove<span className="sr-only"> {ref.filename}</span>
              </button>
            </li>
          ))}
        </ul>
      )}

      {inFlight.length > 0 && (
        <ul className="upload-list" aria-live="polite">
          {inFlight.map((f) => (
            <li key={f.key}>
              <span className="upload-name">{f.filename}</span>
              <span className="upload-progress">
                {f.fraction === null
                  ? 'Uploading…'
                  : `Uploading ${Math.round(f.fraction * 100)}%`}
              </span>
              {/*
                A real progress element, so assistive technology gets the value
                rather than a coloured div. Indeterminate when the browser will
                not tell us the total.
              */}
              <progress
                {...(f.fraction === null ? {} : { value: f.fraction, max: 1 })}
                aria-label={`Uploading ${f.filename}`}
              />
              <span className="upload-size">{formatBytes(f.sizeBytes)}</span>
            </li>
          ))}
        </ul>
      )}

      {/*
        THE PICKER, as a real button-shaped label over a visually hidden input.

        The browser's own control said "No file chosen" directly beneath a
        photo the grantee had just attached -- contradicting the list above it
        -- and rendered "Choose Files" unbranded and small. A mobile review in
        2026-12 put it with the sideways-scroll bug as the change that would
        most help phones, because photos are what the Foundation most wants.

        The INPUT stays the real control: sr-only rather than display:none, so
        it keeps its focus, its accessible name from the field label, and the
        error summary's anchor still lands on it. The label is only the tap
        target, and shows the input's keyboard focus (see .upload-pick in
        form.css). `capture` is deliberately NOT set: it would force the camera
        and hide the photo library, where most of these pictures already are.
      */}
      <input
        {...inputProps}
        ref={inputRef}
        className="sr-only upload-input"
        type="file"
        multiple={maxFiles > 1}
        disabled={remaining === 0}
        accept={acceptAttribute(field.validation?.allowed_mime)}
        onChange={(e) => void start(Array.from(e.target.files ?? []))}
      />
      {remaining > 0 && (
        <label
          htmlFor={String(inputProps.id ?? '')}
          className="btn secondary upload-pick"
          aria-hidden="true"
        >
          {/*
            NAMED FOR WHAT THE FIELD TAKES. Every multi-file field said "Add
            photos or video", including the one that asks for PDFs and
            spreadsheets (2026-12 review). Only a field that accepts nothing
            but images and video says so.
          */}
          {value.length === 0
            ? maxFiles > 1
              ? onlyMedia(field.validation?.allowed_mime)
                ? 'Add photos or video'
                : 'Add files'
              : 'Choose a file'
            : maxFiles > 1
              ? 'Add another'
              : 'Replace the file'}
        </label>
      )}

      {remaining === 0 && value.length > 0 && (
        <p className="help">
          {maxFiles === 1
            ? 'Remove the file above to attach a different one.'
            : `That is all ${maxFiles} files. Remove one to attach another.`}
        </p>
      )}

      {failures.length > 0 && (
        <div className="upload-errors" role="alert">
          {failures.map((f, i) => (
            <p key={`${f.filename}-${i}`} className="error">
              {f.filename ? <strong>{f.filename}: </strong> : null}
              {f.message}
            </p>
          ))}
        </div>
      )}
    </div>
  );
}

/** True when every allowed type is an image or a video. */
function onlyMedia(allowed: unknown): boolean {
  if (!Array.isArray(allowed) || allowed.length === 0) return false;
  return allowed.every(
    (m) => typeof m === 'string' && (m.startsWith('image/') || m.startsWith('video/')),
  );
}
