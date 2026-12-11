export interface LibraryBook {
  id: string;
  title: string;
  author: string | null;
  coverRelPath: string | null;
  collection: string | null;
  importedAt?: number;
}

export function coverSrc(book: LibraryBook): string | null {
  return book.coverRelPath ? `books://localhost/cover/${book.id}` : null;
}

export function imageSrc(name: string): string {
  return `books://localhost/image/${name}`;
}
