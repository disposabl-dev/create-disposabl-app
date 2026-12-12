export function createStarter(options: {
  name: string;
  slug: string;
  platforms?: string[];
  features?: string[];
}, receiver?: string): Record<string, string>;
