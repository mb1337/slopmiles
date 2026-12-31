import { useEffect, useId, useRef, useState } from 'react';
import { Camera, Check, ImagePlus, Trash2, X } from 'lucide-react';
import type { ShoeWithStats, UnitPreference } from '../../shared/types';
import { buildShoeImageUrl } from '../../shared/runShoes';
import { prepareShoeImageUpload } from '../lib/imageUpload';
import { RunningShoeSvg } from './ShoeThumbnail';

const METERS_PER_MILE = 1609.344;
const METERS_PER_KM = 1000;

function metersToUnitValue(meters: number | undefined, units: UnitPreference): string {
  if (!meters || !Number.isFinite(meters) || meters <= 0) return '';
  const val = units === 'mi' ? meters / METERS_PER_MILE : meters / METERS_PER_KM;
  const rounded = Math.round(val * 10) / 10;
  return Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(1);
}

function unitValueToMeters(raw: string, units: UnitPreference): number | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const num = Number(trimmed);
  if (!Number.isFinite(num) || num < 0) return Number.NaN;
  const factor = units === 'mi' ? METERS_PER_MILE : METERS_PER_KM;
  return Math.round(num * factor);
}

/** When editing, the text and color fields are left out unless they changed. */
export interface ShoeFormSubmitPayload {
  name?: string;
  brand?: string | null;
  initialDistanceMeters: number;
  maxDistanceMeters: number | null;
  notes?: string | null;
  accentColor?: string | null;
  imageDataUrl?: string;
  removeImage?: boolean;
}

interface ShoeFormDialogProps {
  open: boolean;
  shoe: ShoeWithStats | null; // null => Add Shoe
  units: UnitPreference;
  onClose: () => void;
  onSubmit: (payload: ShoeFormSubmitPayload, editingShoeId: string | null) => Promise<void>;
}

export function ShoeFormDialog({
  open,
  shoe,
  units,
  onClose,
  onSubmit,
}: ShoeFormDialogProps) {
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const pressedOutsideRef = useRef(false);

  const titleId = useId();
  const errorId = useId();
  const nameId = useId();
  const brandId = useId();
  const initialDistId = useId();
  const maxDistId = useId();
  const notesId = useId();
  const accentId = useId();
  const photoInputId = useId();

  const [name, setName] = useState('');
  const [brand, setBrand] = useState('');
  const [initialDist, setInitialDist] = useState('');
  const [maxDist, setMaxDist] = useState('');
  const [notes, setNotes] = useState('');
  const [accentColor, setAccentColor] = useState('');

  const [pendingImageDataUrl, setPendingImageDataUrl] = useState<string | null>(null);
  const [removeExistingImage, setRemoveExistingImage] = useState(false);
  const [processingImage, setProcessingImage] = useState(false);
  const [isDraggingOver, setIsDraggingOver] = useState(false);

  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const unitLabel = units === 'mi' ? 'mi' : 'km';
  const maxPresets = units === 'mi' ? [300, 400, 500] : [500, 650, 800];

  // Hydrate form fields whenever dialog opens or editing shoe changes
  useEffect(() => {
    if (!open) return;
    setName(shoe?.name ?? '');
    setBrand(shoe?.brand ?? '');
    setInitialDist(
      shoe && shoe.initialDistanceMeters > 0
        ? metersToUnitValue(shoe.initialDistanceMeters, units)
        : ''
    );
    setMaxDist(
      shoe
        ? metersToUnitValue(shoe.maxDistanceMeters, units)
        : units === 'mi'
          ? '400'
          : '650'
    );
    setNotes(shoe?.notes ?? '');
    setAccentColor(shoe?.accentColor ?? '');
    setPendingImageDataUrl(null);
    setRemoveExistingImage(false);
    setProcessingImage(false);
    setIsDraggingOver(false);
    setError(null);
  }, [open, shoe, units]);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (open) {
      if (!dialog.open) dialog.showModal();
    } else if (dialog.open) {
      dialog.close();
    }
  }, [open]);

  const existingImageUrl = shoe && !removeExistingImage ? buildShoeImageUrl(shoe) : null;
  const previewSrc = pendingImageDataUrl ?? existingImageUrl;

  const handleSelectedFile = async (file: File | null | undefined) => {
    if (!file) return;
    setError(null);
    setProcessingImage(true);
    try {
      const optimized = await prepareShoeImageUpload(file);
      setPendingImageDataUrl(optimized);
      setRemoveExistingImage(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to process shoe image.');
    } finally {
      setProcessingImage(false);
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  };

  const handleClearImage = () => {
    setPendingImageDataUrl(null);
    if (shoe?.hasImage) {
      setRemoveExistingImage(true);
    }
    if (fileInputRef.current) fileInputRef.current.value = '';
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);

    const trimmedName = name.trim();

    const parsedInitial = initialDist.trim() ? unitValueToMeters(initialDist, units) : 0;
    if (parsedInitial === null || Number.isNaN(parsedInitial) || parsedInitial < 0) {
      setError(`Starting mileage must be a valid non-negative number in ${unitLabel}.`);
      return;
    }

    const parsedMax = maxDist.trim() ? unitValueToMeters(maxDist, units) : null;
    if (parsedMax !== null && (Number.isNaN(parsedMax) || parsedMax <= 0)) {
      setError(`Target lifespan must be greater than 0 ${unitLabel}, or left blank.`);
      return;
    }

    // The coach may fill these in from the photo while the dialog is open: send only what the
    // athlete changed, so saving doesn't blank them again.
    const changed = (value: string, original: string | undefined) =>
      !shoe || value !== (original ?? '');

    setSaving(true);
    try {
      await onSubmit(
        {
          ...(changed(trimmedName, shoe?.name) ? { name: trimmedName } : {}),
          ...(changed(brand.trim(), shoe?.brand) ? { brand: brand.trim() || null } : {}),
          initialDistanceMeters: parsedInitial,
          maxDistanceMeters: parsedMax,
          ...(changed(notes.trim(), shoe?.notes) ? { notes: notes.trim() || null } : {}),
          ...(changed(accentColor, shoe?.accentColor) ? { accentColor: accentColor || null } : {}),
          ...(pendingImageDataUrl ? { imageDataUrl: pendingImageDataUrl } : {}),
          ...(removeExistingImage && !pendingImageDataUrl ? { removeImage: true } : {}),
        },
        shoe?.id ?? null
      );
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  };

  const isPointerOutside = (e: React.PointerEvent<HTMLDialogElement>) => {
    const dialog = dialogRef.current;
    if (!dialog) return false;
    const rect = dialog.getBoundingClientRect();
    return (
      e.clientX < rect.left ||
      e.clientX > rect.right ||
      e.clientY < rect.top ||
      e.clientY > rect.bottom
    );
  };

  return (
    <dialog
      ref={dialogRef}
      {...({ closedby: 'any' } as Record<string, string>)}
      aria-labelledby={titleId}
      onClose={onClose}
      onPointerDown={(e) => {
        pressedOutsideRef.current = isPointerOutside(e);
      }}
      onPointerUp={(e) => {
        if (pressedOutsideRef.current && isPointerOutside(e)) {
          pressedOutsideRef.current = false;
          onClose();
        }
      }}
      className="slop-confirm-dialog slop-shoe-dialog rounded-2xl border border-black/[0.08] bg-slop-surface p-0 text-slop-ink shadow-2xl dark:border-white/[0.1]"
    >
      <div className="max-h-[calc(100dvh-2rem)] overflow-y-auto p-5 sm:p-6">
        <div className="flex items-center justify-between gap-3">
          <h1 id={titleId} className="font-display text-lg font-bold text-slop-ink">
            {shoe ? 'Edit Shoe' : 'Add Shoe'}
          </h1>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close dialog"
            className="flex h-8 w-8 items-center justify-center rounded-lg text-stone-500 transition hover:bg-slop-panel hover:text-slop-ink dark:text-stone-400"
          >
            <X aria-hidden="true" className="h-4 w-4" />
          </button>
        </div>

        {error && (
          <div
            id={errorId}
            role="alert"
            className="mt-3 rounded-xl border border-rose-200 border-l-3 border-l-rose-500 bg-rose-50/75 px-3.5 py-2.5 text-xs font-semibold text-rose-900 dark:border-rose-500/25 dark:border-l-rose-400 dark:bg-rose-950/50 dark:text-rose-200"
          >
            {error}
          </div>
        )}

        <form
          aria-labelledby={titleId}
          onSubmit={(e) => void handleSubmit(e)}
          noValidate
          className="mt-4 space-y-4"
        >
          {/* Shoe Photo Upload */}
          <div>
            <span className="block text-xs font-bold text-stone-700 dark:text-stone-300">
              Shoe Photo
            </span>
            <div
              onDragOver={(e) => {
                e.preventDefault();
                setIsDraggingOver(true);
              }}
              onDragLeave={() => setIsDraggingOver(false)}
              onDrop={(e) => {
                e.preventDefault();
                setIsDraggingOver(false);
                const file = e.dataTransfer.files?.[0];
                if (file) void handleSelectedFile(file);
              }}
              className={`mt-1.5 flex items-center gap-3.5 rounded-xl border border-dashed p-3 transition ${
                isDraggingOver
                  ? 'border-slop-accent bg-slop-soft-tint/70'
                  : 'border-black/[0.16] bg-slop-panel/60 dark:border-white/[0.18]'
              }`}
            >
              <div className="relative flex h-20 w-24 shrink-0 items-center justify-center overflow-hidden rounded-xl bg-slop-ground ring-1 ring-black/[0.08] dark:ring-white/[0.1]">
                {previewSrc ? (
                  <img
                    src={previewSrc}
                    alt={`${name.trim() || brand.trim() || 'Shoe'} preview`}
                    className="h-full w-full object-cover"
                  />
                ) : (
                  <RunningShoeSvg className="h-8 w-8 text-stone-400 dark:text-stone-500" />
                )}
              </div>

              <div className="min-w-0 flex-1 space-y-2">
                <p className="text-xs text-stone-600 dark:text-stone-400">
                  Makes your shoes easy to spot when you tag a run. The AI coach, if it&rsquo;s on, reads the
                  photo to fill in the brand, model, notes and color you leave blank.
                </p>
                <div className="flex flex-wrap items-center gap-2">
                  <label
                    htmlFor={photoInputId}
                    className="slop-btn inline-flex min-h-9 cursor-pointer items-center gap-1.5 rounded-lg border border-black/[0.12] bg-slop-ground px-3 py-1.5 text-xs font-bold text-slop-ink hover:bg-slop-panel focus-within:outline-2 focus-within:outline-offset-2 focus-within:outline-slop-accent dark:border-white/[0.14]"
                  >
                    {previewSrc ? (
                      <Camera aria-hidden="true" className="h-3.5 w-3.5 text-slop-accent" />
                    ) : (
                      <ImagePlus aria-hidden="true" className="h-3.5 w-3.5 text-slop-accent" />
                    )}
                    <span>
                      {processingImage
                        ? 'Processing...'
                        : previewSrc
                          ? 'Change photo'
                          : 'Upload photo'}
                    </span>
                    <input
                      ref={fileInputRef}
                      id={photoInputId}
                      name="photo"
                      type="file"
                      accept="image/*"
                      disabled={processingImage || saving}
                      onChange={(e) => void handleSelectedFile(e.target.files?.[0])}
                      className="sr-only"
                    />
                  </label>

                  {previewSrc && (
                    <button
                      type="button"
                      onClick={handleClearImage}
                      disabled={processingImage || saving}
                      className="inline-flex min-h-9 items-center gap-1 rounded-lg px-2.5 py-1.5 text-xs font-bold text-stone-500 transition hover:bg-rose-50 hover:text-rose-700 disabled:opacity-50 dark:text-stone-400 dark:hover:bg-rose-500/20 dark:hover:text-rose-300"
                    >
                      <Trash2 aria-hidden="true" className="h-3.5 w-3.5" />
                      Remove
                    </button>
                  )}
                </div>
              </div>
            </div>
          </div>

          {/* Name & Brand */}
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <label
                htmlFor={nameId}
                className="block text-xs font-bold text-stone-700 dark:text-stone-300"
              >
                Model / Nickname
              </label>
              <input
                id={nameId}
                name="name"
                type="text"
                autoFocus
                enterKeyHint="next"
                maxLength={80}
                value={name}
                onChange={(e) => {
                  setName(e.target.value);
                  if (error) setError(null);
                }}
                placeholder="Pegasus 41"
                className="slop-input mt-1 w-full rounded-xl px-3 py-2 text-base font-medium sm:text-sm"
              />
            </div>

            <div>
              <label
                htmlFor={brandId}
                className="block text-xs font-bold text-stone-700 dark:text-stone-300"
              >
                Brand
              </label>
              <input
                id={brandId}
                name="brand"
                type="text"
                enterKeyHint="next"
                maxLength={60}
                value={brand}
                onChange={(e) => setBrand(e.target.value)}
                placeholder="Nike, Saucony, ASICS..."
                className="slop-input mt-1 w-full rounded-xl px-3 py-2 text-base sm:text-sm"
              />
            </div>
          </div>

          {/* Initial Mileage & Max Lifespan */}
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <label
                htmlFor={initialDistId}
                className="block text-xs font-bold text-stone-700 dark:text-stone-300"
              >
                Starting mileage ({unitLabel})
              </label>
              <input
                id={initialDistId}
                name="initialDistance"
                type="text"
                inputMode="decimal"
                enterKeyHint="next"
                value={initialDist}
                onChange={(e) => {
                  setInitialDist(e.target.value);
                  if (error) setError(null);
                }}
                placeholder="0"
                className="slop-input mt-1 w-full rounded-xl px-3 py-2 font-mono-num text-base sm:text-sm"
              />
              <p className="mt-1 text-[11px] text-stone-500 dark:text-stone-400">
                Prior {unitLabel} before tracking here.
              </p>
            </div>

            <div>
              <label
                htmlFor={maxDistId}
                className="block text-xs font-bold text-stone-700 dark:text-stone-300"
              >
                Target lifespan ({unitLabel})
              </label>
              <input
                id={maxDistId}
                name="maxDistance"
                type="text"
                inputMode="decimal"
                enterKeyHint="next"
                value={maxDist}
                onChange={(e) => {
                  setMaxDist(e.target.value);
                  if (error) setError(null);
                }}
                placeholder={units === 'mi' ? '400' : '650'}
                className="slop-input mt-1 w-full rounded-xl px-3 py-2 font-mono-num text-base sm:text-sm"
              />
              <div className="mt-1.5 flex flex-wrap gap-1">
                {maxPresets.map((preset) => {
                  const active = maxDist.trim() === String(preset);
                  return (
                    <button
                      key={preset}
                      type="button"
                      aria-pressed={active}
                      onClick={() => setMaxDist(String(preset))}
                      className={`rounded-md px-2 py-0.5 font-mono-num text-[11px] font-bold transition ${
                        active
                          ? 'bg-slop-accent text-white'
                          : 'border border-black/[0.08] bg-slop-panel text-stone-600 hover:bg-black/[0.05] dark:border-white/[0.1] dark:text-stone-300 dark:hover:bg-white/[0.08]'
                      }`}
                    >
                      {preset} {unitLabel}
                    </button>
                  );
                })}
              </div>
            </div>
          </div>

          {/* Notes */}
          <div>
            <label
              htmlFor={notesId}
              className="block text-xs font-bold text-stone-700 dark:text-stone-300"
            >
              Notes
            </label>
            <input
              id={notesId}
              name="notes"
              type="text"
              enterKeyHint="done"
              maxLength={500}
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder="Daily trainer, speed workouts, race day..."
              className="slop-input mt-1 w-full rounded-xl px-3 py-2 text-base sm:text-sm"
            />
          </div>

          <div>
            <label
              htmlFor={accentId}
              className="block text-xs font-bold text-stone-700 dark:text-stone-300"
            >
              Accent Color
            </label>
            <div className="mt-1 flex items-center gap-3">
              <input
                id={accentId}
                name="accentColor"
                type="color"
                value={accentColor || '#a8a29e'}
                onChange={(e) => setAccentColor(e.target.value)}
                className={`h-10 w-14 cursor-pointer rounded-lg border border-black/[0.12] bg-slop-ground p-1 dark:border-white/[0.14] ${
                  accentColor ? '' : 'opacity-50'
                }`}
              />
              {accentColor ? (
                <button
                  type="button"
                  onClick={() => setAccentColor('')}
                  className="slop-btn min-h-9 rounded-lg px-2 text-xs font-bold text-stone-600 hover:text-slop-ink dark:text-stone-400"
                >
                  Clear color
                </button>
              ) : (
                <span className="text-xs text-stone-500 dark:text-stone-400">None</span>
              )}
            </div>
          </div>

          {/* Actions */}
          <div className="flex flex-wrap justify-end gap-2 border-t border-black/[0.07] pt-4 dark:border-white/[0.08]">
            <button
              type="button"
              onClick={onClose}
              disabled={saving}
              className="slop-btn rounded-xl border border-black/[0.09] bg-slop-ground px-4 py-2 text-xs font-bold text-stone-700 hover:bg-slop-panel disabled:opacity-50 dark:border-white/[0.12] dark:text-stone-300"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={saving || processingImage}
              className="slop-btn bg-slop-accent inline-flex min-h-10 items-center justify-center gap-1.5 rounded-xl px-4 py-2 text-xs font-bold text-white disabled:opacity-60"
            >
              <Check aria-hidden="true" className="h-3.5 w-3.5" />
              {saving ? 'Saving...' : shoe ? 'Save Changes' : 'Add Shoe'}
            </button>
          </div>
        </form>
      </div>
    </dialog>
  );
}
