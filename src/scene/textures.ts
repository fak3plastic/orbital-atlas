/**
 * Runtime texture loader for the planetary surface maps.
 *
 * `src/data/textures.json` (written by scripts/fetch-textures.mjs) lists one or more
 * equirectangular maps per body: `albedo` (colour), `night` (city lights), `clouds`
 * (white-on-black coverage), `ring` (radial alpha strip) and `sun` (photosphere detail).
 * Everything is loaded before the scene is built, so the first rendered frame already
 * shows the real maps; bodies without a map keep the procedural shader.
 */
import * as THREE from 'three';
import manifest from '../data/textures.json';

export type MapRole = 'albedo' | 'night' | 'clouds' | 'ring' | 'sun';

export type BodyMaps = Partial<Record<MapRole, THREE.Texture>>;

export interface TextureSet {
  maps: Record<string, BodyMaps>;
  loaded: number;
  expected: number;
  failed: string[];
  attribution: string;
  source: string;
  projection: string;
}

interface ManifestShape {
  generatedAt: string;
  source: string;
  attribution: string;
  projection: string;
  maps: Record<string, Partial<Record<MapRole, string>>>;
}

const textureManifest = manifest as ManifestShape;

function configure(texture: THREE.Texture, bodyId: string, role: MapRole): THREE.Texture {
  // Albedo / night / clouds / sun are sRGB colour maps; the ring strip is a linear alpha ramp.
  texture.colorSpace = role === 'ring' ? THREE.NoColorSpace : THREE.SRGBColorSpace;
  texture.wrapS = THREE.RepeatWrapping; // longitude wraps around the sphere
  texture.wrapT = THREE.ClampToEdgeWrapping;
  texture.minFilter = THREE.LinearMipmapLinearFilter;
  texture.magFilter = THREE.LinearFilter;
  texture.anisotropy = 4;
  texture.name = `${bodyId}:${role}`;
  texture.needsUpdate = true;
  return texture;
}

/** Load every map named in the manifest. Never rejects: missing files are reported. */
export async function loadTextures(baseUrl: string = import.meta.env.BASE_URL): Promise<TextureSet> {
  const loader = new THREE.TextureLoader();
  const maps: Record<string, BodyMaps> = {};
  const failed: string[] = [];
  const jobs: Promise<void>[] = [];
  let loaded = 0;
  let expected = 0;

  for (const [bodyId, roles] of Object.entries(textureManifest.maps)) {
    for (const [role, relativePath] of Object.entries(roles)) {
      if (!relativePath) continue;
      expected++;
      const url = `${baseUrl}${relativePath}`;
      jobs.push(
        loader
          .loadAsync(url)
          .then((texture) => {
            configure(texture, bodyId, role as MapRole);
            (maps[bodyId] ??= {})[role as MapRole] = texture;
            loaded++;
          })
          .catch((err: Error) => {
            failed.push(`${bodyId}:${role} (${err.message})`);
          })
      );
    }
  }

  await Promise.all(jobs);
  return {
    maps,
    loaded,
    expected,
    failed,
    attribution: textureManifest.attribution,
    source: textureManifest.source,
    projection: textureManifest.projection,
  };
}

/** Bodies that have an albedo (colour) map, in manifest order. */
export function mappedBodies(textures: TextureSet | null): string[] {
  if (!textures) return [];
  return Object.entries(textures.maps)
    .filter(([, roles]) => !!roles.albedo)
    .map(([id]) => id);
}
