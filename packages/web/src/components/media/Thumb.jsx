import { memo, useEffect, useState } from 'react';
import { MEDIA_TYPE } from '@photo-quest/shared';
import { getThumbnail } from '../../services/thumbnail.js';
import { Icon } from '../ui/index.js';

/**
 * Client-generated preview of a media item.
 *
 * Produces the image on the browser from the source the API already serves
 * (`/image/:id` or `/stream/:id`), so the server keeps no thumbnail cache.
 * The same cached preview is reused across grids and survives offline.
 *
 * Renders a type icon when there is no media to preview or generation fails.
 *
 * @param {Object} props
 * @param {{ id: number, type?: string, thumbnail_time?: number|null, title?: string }} props.media
 * @param {string} [props.alt]
 * @param {string} [props.className]
 * @param {number} [props.size] - fixed square size for tiny previews
 * @param {'image'|'video'|'list'|'folder'} [props.fallbackIcon]
 * @param {string} [props.fallbackIconClassName] - icon classes for the fallback (default `icon-md text-mut`)
 * @param {(loaded: boolean) => void} [props.onReady]
 */
export default memo(function Thumb({
  media,
  alt = '',
  className = '',
  size,
  fallbackIcon,
  fallbackIconClassName = 'icon-md text-mut',
  onReady,
}) {
  const [url, setUrl] = useState(null);
  const [failed, setFailed] = useState(false);

  const id = media?.id;
  const type = media?.type || MEDIA_TYPE.IMAGE;
  const thumbnailTime = type === MEDIA_TYPE.VIDEO ? media?.thumbnail_time ?? null : null;

  useEffect(() => {
    if (!id) { setUrl(null); setFailed(false); return undefined; }
    let cancelled = false;
    setFailed(false);
    getThumbnail({ id, type, thumbnail_time: thumbnailTime })
      .then(({ url: nextUrl }) => {
        if (!cancelled) setUrl(nextUrl);
      })
      .catch(() => {
        if (!cancelled) {
          setUrl(null);
          setFailed(true);
        }
      });
    return () => { cancelled = true; };
  }, [id, type, thumbnailTime]);

  useEffect(() => {
    if (onReady) onReady(Boolean(url) && !failed);
  }, [url, failed, onReady]);

  if (failed || !id) {
    return (
      <span
        className={['thumb-fallback', className].filter(Boolean).join(' ')}
        style={size ? { width: size, height: size } : undefined}
      >
        <Icon
          name={fallbackIcon || (type === MEDIA_TYPE.IMAGE ? 'image' : 'video')}
          className={fallbackIconClassName}
        />
      </span>
    );
  }

  if (!url) {
    /* Reserve the slot while the frame is decoded so the grid does not jump. */
    return (
      <span
        className={['thumb-loading', className].filter(Boolean).join(' ')}
        style={size ? { width: size, height: size } : undefined}
        aria-hidden="true"
      />
    );
  }

  return (
    <img
      className={className}
      style={size ? { width: size, height: size } : undefined}
      src={url}
      alt={alt}
      loading="lazy"
      draggable={false}
    />
  );
});
