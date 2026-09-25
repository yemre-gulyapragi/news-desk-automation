export type DraftAssetView = {
  id: string;
  path: string;
  kind: string;
  reason: string;
};

export type DraftView = {
  id: string;
  title: string;
  summary: string;
  body: string;
  captionX: string;
  captionInstagram: string;
  captionFacebook: string;
  sourceName: string;
  sourceUrl: string;
  sourceDate: string;
  personName: string;
  topicHint: string;
  status: string;
  channels: string;
  rejectReason: string;
  siteSlug: string;
  siteError: string;
  facebookPostId: string;
  instagramPostId: string;
  instagramStoryId: string;
  xPostId: string;
  socialError: string;
  socialQueuedAt?: string | null;
  socialPublishedAt?: string | null;
  createdAt: string;
  rawItem: {
    title: string;
    content: string;
    url: string;
    qualityScore: number;
    source: { name: string; type: string; trust: string };
  };
  assets: DraftAssetView[];
};
