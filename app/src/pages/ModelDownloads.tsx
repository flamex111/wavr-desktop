import { useCallback, useEffect, useState } from 'react';
import { AudioWaveform, Download, Trash2 } from 'lucide-react';
import {
  WAVR_MODELS,
  deleteModel,
  downloadModel,
  modelStatus,
  type ModelStatus,
  type WavrModel,
} from '@/playback/automix/analysis/modelStore';
import { settingsUi } from './settingsStyles';

/**
 * Settings → Playback → Automix & Karaoke Models: the ONNX models are not
 * bundled with the installer; they download on first use (or here, ahead
 * of time) and are cached on this device. Progress and delete live here.
 */
function ModelRow({ model }: { model: WavrModel }) {
  const [status, setStatus] = useState<ModelStatus | null>(null);
  const [progress, setProgress] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(() => {
    void modelStatus(model.file).then(setStatus);
  }, [model.file]);
  useEffect(refresh, [refresh]);

  const download = async () => {
    setError(null);
    setProgress(0);
    const bytes = await downloadModel(model.file, (loaded, total) =>
      setProgress((prev) => (total ? Math.min(100, Math.round((loaded / total) * 100)) : (prev ?? 0))),
    );
    setProgress(null);
    if (!bytes) {
      setError('Download failed. Check your connection and try again.');
    }
    refresh();
  };

  const remove = async () => {
    await deleteModel(model.file);
    refresh();
  };

  const downloading = progress !== null;
  const size = status?.bytes
    ? `${(status.bytes / (1024 * 1024)).toFixed(1)} MB`
    : `about ${model.approxMb} MB`;

  return (
    <div className={`${settingsUi.row} gap-4`}>
      <span className={settingsUi.rowIcon} aria-hidden="true">
        <AudioWaveform size={18} />
      </span>
      <span className={settingsUi.rowText}>
        <span>{model.label}</span>
        <span className={settingsUi.rowDetail}>
          {model.detail}{' '}
          {downloading
            ? `Downloading… ${progress}%`
            : status?.cached
              ? `Downloaded (${size}).`
              : `Not downloaded (${size}). Downloads automatically when Automix or Karaoke first needs it.`}
        </span>
        {error && <span className="type-callout text-destructive">{error}</span>}
        {downloading && (
          <span className="mt-1 block h-1 w-48 overflow-hidden rounded-pill bg-quaternary" aria-hidden="true">
            <span className="block h-full bg-key-bg transition-[width]" style={{ width: `${progress}%` }} />
          </span>
        )}
      </span>
      {status?.cached && !downloading ? (
        <button type="button" className={`${settingsUi.secondaryButton} inline-flex items-center gap-1.5`} onClick={() => void remove()}>
          <Trash2 size={14} aria-hidden="true" /> Delete
        </button>
      ) : (
        <button
          type="button"
          className={`${settingsUi.primaryButton} inline-flex items-center gap-1.5`}
          disabled={downloading}
          onClick={() => void download()}
        >
          <Download size={14} aria-hidden="true" /> {downloading ? `${progress}%` : 'Download'}
        </button>
      )}
    </div>
  );
}

export function ModelDownloads() {
  return (
    <div className="mt-5">
      <h2 className={settingsUi.sectionHeader}>Automix &amp; Karaoke Models</h2>
      <section className={settingsUi.group}>
        {WAVR_MODELS.map((model) => (
          <ModelRow key={model.file} model={model} />
        ))}
      </section>
      <p className={settingsUi.footer}>
        Models are downloaded once and kept on this device; they are not part of the installer. Without them,
        Automix and Karaoke still work with simpler analysis.
      </p>
    </div>
  );
}
