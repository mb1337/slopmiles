interface MascotImageProps {
  src: string;
  avifSrc?: string;
  alt?: string;
  className?: string;
  loading?: 'eager' | 'lazy';
  ariaHidden?: boolean;
}

export function MascotImage({
  src,
  avifSrc,
  alt = '',
  className = 'h-full w-full scale-105 object-cover',
  loading = 'eager',
  ariaHidden = true,
}: MascotImageProps) {
  const resolvedAvif = avifSrc ?? (src.endsWith('.png') ? src.replace(/\.png$/, '.avif') : undefined);
  return (
    <picture className="block h-full w-full">
      {resolvedAvif && <source srcSet={resolvedAvif} type="image/avif" />}
      <img
        src={src}
        alt={alt}
        width={256}
        height={256}
        loading={loading}
        decoding="async"
        aria-hidden={ariaHidden}
        className={className}
      />
    </picture>
  );
}
