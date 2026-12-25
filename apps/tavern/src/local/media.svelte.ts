import { characterImageUrl } from '../../shared/character-images';
import { read } from './database';

export function useImage(id: () => string | undefined, kind: 'avatar' | 'portrait') {
  let url = $state('');
  $effect(() => {
    const key = id();
    url = '';
    if (!key) return;
    if (!key.startsWith('local:')) {
      url = characterImageUrl(key, kind);
      return;
    }
    let disposed = false;
    let objectUrl = '';
    read<Blob>('media', key).then(blob => {
      if (!disposed && blob) url = objectUrl = URL.createObjectURL(blob);
    }).catch(() => {});
    return () => {
      disposed = true;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  });
  return { get url() { return url; } };
}
