import rss from '@astrojs/rss';
import { getCollection } from 'astro:content';

export async function GET(context) {
  const [blogPosts, productPosts] = await Promise.all([
    getCollection('blog'),
    getCollection('products'),
  ]);

  // One feed for the whole site: essays and product notes interleaved by date.
  const posts = [
    ...blogPosts.map((post) => ({ data: post.data, link: `/blog/${post.id}/` })),
    ...productPosts.map((post) => ({ data: post.data, link: `/products/${post.id}/` })),
  ].sort((a, b) => b.data.pubDate.valueOf() - a.data.pubDate.valueOf());

  return rss({
    title: 'Engineering Notes',
    description: 'Technical Writing',
    site: context.site,
    items: posts.map((post) => ({
      title: post.data.title,
      pubDate: post.data.pubDate,
      description: post.data.description,
      link: post.link,
    })),
  });
}
