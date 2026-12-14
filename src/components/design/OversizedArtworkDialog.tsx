import React from 'react';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog';
import FileUploader from '@/components/ui/FileUploader';
import { ARTWORK_ACCEPT, MAX_ARTWORK_MB } from '@/utils/uploadArtworkFile';

interface Props {
  bytes: number;
  hasArtwork: boolean;
  onDismiss: () => void;
  onUpload: (file: File) => void;
}

export default function OversizedArtworkDialog({ bytes, hasArtwork, onDismiss, onUpload }: Props) {
  const roundedMB = Math.round(bytes / (1024 * 1024));
  return (
    <Dialog open onOpenChange={open => { if (!open) onDismiss(); }}>
      <DialogContent className="max-h-[90dvh] w-[calc(100%-2rem)] max-w-sm overflow-y-auto rounded-xl">
        <DialogTitle className="pr-8 text-xl">This file is too large</DialogTitle>
        <DialogDescription>
          {roundedMB > MAX_ARTWORK_MB && <>Your file is about {roundedMB} MB. </>}
          You can upload up to {MAX_ARTWORK_MB} MB.
          {hasArtwork && ' Your previous artwork is still selected.'}
        </DialogDescription>
        <FileUploader
          label="Choose a smaller file"
          subText="PNG, JPG, WebP, or PDF"
          acceptedTypes={ARTWORK_ACCEPT}
          onUpload={file => { onDismiss(); onUpload(file); }}
        />
        <p className="text-sm text-slate-700">
          Need to use the original? Email a download link to{' '}
          <a className="break-words font-semibold text-[#18448D] underline"
            href="mailto:support@bannersonthefly.com?subject=Large%20artwork%20download%20link">
            support@bannersonthefly.com
          </a>.
        </p>
      </DialogContent>
    </Dialog>
  );
}
