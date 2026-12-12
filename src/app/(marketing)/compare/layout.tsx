import { searchMetadata } from '@/lib/search-metadata';

export const metadata = searchMetadata(
  'Compare Yachts Side by Side | Gray Yachts',
  'Compare two yachts side by side. Paste a listing link and line up price, year, length, cabins, engines, and the rest of the details.',
  '/compare',
);

export default function CompareLayout({ children }: { children: React.ReactNode }) {
  return children;
}
