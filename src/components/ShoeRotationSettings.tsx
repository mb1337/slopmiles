import { useEffect, useState } from 'react';
import type { ShoeWithStats, UnitPreference } from '../../shared/types';
import { getScrollBehavior } from '../lib/browser';
import { ShoeFormDialog, type ShoeFormSubmitPayload } from './ShoeFormDialog';
import { ShoesSection } from './ShoesSection';

export interface ShoeRotationSettingsProps {
  shoes: ShoeWithStats[];
  units: UnitPreference;
  /** Non-zero when the Training tab's Shoes button opened Settings: scroll the section into view. */
  focusSignal?: number;
  onFocused?: () => void;
  onSaveShoe: (payload: ShoeFormSubmitPayload, editingShoeId: string | null) => Promise<void>;
  onToggleRetireShoe: (shoe: ShoeWithStats) => Promise<void>;
  onDeleteShoe: (shoeId: string) => Promise<void>;
  onReorderShoes: (orderedIds: string[]) => Promise<void>;
}

/** The Shoe Rotation section of Settings, with its add/edit dialog. */
export function ShoeRotationSettings({
  shoes,
  units,
  focusSignal = 0,
  onFocused,
  onSaveShoe,
  onToggleRetireShoe,
  onDeleteShoe,
  onReorderShoes,
}: ShoeRotationSettingsProps) {
  const [dialogOpen, setDialogOpen] = useState(false);
  const [editingShoe, setEditingShoe] = useState<ShoeWithStats | null>(null);

  useEffect(() => {
    if (!focusSignal) return;
    const frame = window.requestAnimationFrame(() => {
      document
        .getElementById('shoe-rotation-section')
        ?.scrollIntoView({ behavior: getScrollBehavior(), block: 'start' });
      onFocused?.();
    });
    return () => window.cancelAnimationFrame(frame);
  }, [focusSignal, onFocused]);

  return (
    <>
      <ShoesSection
        shoes={shoes}
        units={units}
        onAddShoe={() => {
          setEditingShoe(null);
          setDialogOpen(true);
        }}
        onEditShoe={(shoe) => {
          setEditingShoe(shoe);
          setDialogOpen(true);
        }}
        onToggleRetireShoe={onToggleRetireShoe}
        onDeleteShoe={onDeleteShoe}
        onReorderShoes={onReorderShoes}
      />
      <ShoeFormDialog
        open={dialogOpen}
        shoe={editingShoe}
        units={units}
        onClose={() => {
          setDialogOpen(false);
          setEditingShoe(null);
        }}
        onSubmit={onSaveShoe}
      />
    </>
  );
}
