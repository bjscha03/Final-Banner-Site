import { useCallback, useEffect, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { getBannerMaterialByKey } from '@/lib/banner-materials';
import type { MaterialKey } from '@/store/quote';

/** Printing is encoded in the existing material SKU, keeping every price and
 * print-file path on the same source of truth. Artwork state is independent. */
export function useBannerPrinting(isBanner = true) {
  const [params, setParams] = useSearchParams();
  const sides = params.get('sides');
  const editItem = params.get('editItem');
  const linkedMaterial = isBanner && !editItem
    ? getBannerMaterialByKey(params.get('material') ?? '').mapped
    : '13oz';
  const [material, setMaterialState] = useState<MaterialKey>(sides === 'double' ? '18oz_double' : linkedMaterial);
  const lastSingleMaterial = useRef<MaterialKey>(linkedMaterial);

  // A new material link seeds the single-sided choice. Changing only the
  // print sides must preserve a later selection made in the picker.
  useEffect(() => {
    if (!editItem) lastSingleMaterial.current = linkedMaterial;
  }, [linkedMaterial, editItem]);

  useEffect(() => {
    // Cart restoration is authoritative, even for old links without ?sides.
    if (!editItem) setMaterialState(sides === 'double' ? '18oz_double' : lastSingleMaterial.current);
  }, [sides, editItem, linkedMaterial]);

  const setMaterial = useCallback((value: MaterialKey) => {
    if (value !== '18oz_double') lastSingleMaterial.current = value;
    setMaterialState(value);
  }, []);

  const setDoubleSided = (doubleSided: boolean) => {
    setMaterialState(doubleSided ? '18oz_double' : lastSingleMaterial.current);
    const next = new URLSearchParams(params);
    if (doubleSided) next.set('sides', 'double');
    else next.delete('sides');
    setParams(next, { replace: true, preventScrollReset: true });
  };

  return { material, setMaterial, setDoubleSided };
}
