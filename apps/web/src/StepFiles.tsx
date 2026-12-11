import type { FlowRunStepFileView } from '@code-mill/core';
import { Icon } from './icons.js';
import { formatBytes } from './lib/files.js';
import { useProjectScope } from './project.js';

/** Cómo se muestra un archivo dentro del panel, según el tipo con el que lo sirve el servidor. */
export function previewKind(contentType: string): 'image' | 'video' | null {
  if (contentType.startsWith('image/')) return 'image';
  if (contentType.startsWith('video/')) return 'video';
  return null;
}

/**
 * Los archivos que dejó un paso de un flujo. Imágenes y video se ven aquí mismo: `<img>` y
 * `<video>` no ejecutan nada de lo que traiga el archivo, y el servidor nunca los sirve como
 * página. Todo lo demás, y también estos, se descarga.
 */
export function StepFiles({ files, label }: { files: FlowRunStepFileView[]; label: string }) {
  const scope = useProjectScope();
  const fileUrl = (file: FlowRunStepFileView): string =>
    scope.api(`/runs/${file.runId}/artifacts/${file.id}`);
  if (files.length === 0) return null;
  return (
    <div className="step-files">
      <p className="muted">
        {label} ({files.length})
      </p>
      <ul aria-label={label}>
        {files.map((file) => {
          const kind = previewKind(file.contentType);
          return (
            <li key={file.id} className="step-file">
              {kind === 'image' && (
                <a href={fileUrl(file)} download={file.name} title={`Descargar ${file.name}`}>
                  <img src={fileUrl(file)} alt={`Vista previa de ${file.name}`} loading="lazy" />
                </a>
              )}
              {kind === 'video' && (
                <video
                  src={fileUrl(file)}
                  controls
                  preload="metadata"
                  aria-label={`Video ${file.name}`}
                />
              )}
              <div className="artifact">
                <Icon name="file" size={18} strokeWidth={1.8} />
                <div>
                  <div className="mono" title={file.name}>
                    {file.name}
                  </div>
                  <small>{formatBytes(file.sizeBytes)}</small>
                </div>
                <a
                  className="button icon-button"
                  href={fileUrl(file)}
                  download={file.name}
                  aria-label={`Descargar ${file.name}`}
                  title={`Descargar ${file.name}`}
                >
                  <Icon name="download" size={15} />
                </a>
              </div>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
