import { memo } from 'react';
import Thumb from './Thumb.jsx';

/**
 * Small fixed-size preview of a media item, used to visually verify duplicate
 * copies before a destructive merge/delete.
 *
 * Falls back to a type icon when the thumbnail can't be produced (missing
 * file, unreadable, unsupported). Works for both images and videos — previews
 * are generated in the browser from the media the API already serves.
 */
export default memo(function DuplicateThumb({ media, size = 56 }) {
  return (
    <Thumb
      media={media}
      alt={media.title}
      size={size}
      className="duplicate-thumb"
    />
  );
});
