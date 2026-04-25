import { Hono } from "npm:hono";
import { cors } from "npm:hono/cors";
import { logger } from "npm:hono/logger";
import * as kv from "./kv_store.tsx";
import { createClient } from "jsr:@supabase/supabase-js@2.49.8";

const app = new Hono();

// Enable logger
app.use('*', logger(console.log));

// Enable CORS for all routes and methods
app.use(
  "/*",
  cors({
    origin: "*",
    allowHeaders: ["Content-Type", "Authorization"],
    allowMethods: ["GET", "POST", "PUT", "DELETE", "OPTIONS"],
    exposeHeaders: ["Content-Length"],
    maxAge: 600,
  }),
);

// Initialize Supabase Storage buckets
const initStorage = async () => {
  const supabase = createClient(
    Deno.env.get('SUPABASE_URL')!,
    Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!
  );

  const bucketName = 'make-28078c2a-lost-found-items';
  const { data: buckets } = await supabase.storage.listBuckets();
  const bucketExists = buckets?.some(bucket => bucket.name === bucketName);

  if (!bucketExists) {
    await supabase.storage.createBucket(bucketName, {
      public: false,
      fileSizeLimit: 5242880 // 5MB
    });
  }
};

initStorage().catch(console.error);

// Health check endpoint
app.get("/make-server-28078c2a/health", (c) => {
  return c.json({ status: "ok" });
});

// Sign up endpoint - restricted to @niet.co.in emails
app.post("/make-server-28078c2a/signup", async (c) => {
  try {
    const { email, password, name } = await c.req.json();

    // Validate email domain
    if (!email.endsWith('@niet.co.in')) {
      return c.json({
        error: 'Sign up is restricted to @niet.co.in email addresses only'
      }, 400);
    }

    const supabase = createClient(
      Deno.env.get('SUPABASE_URL')!,
      Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!
    );

    const { data, error } = await supabase.auth.admin.createUser({
      email,
      password,
      user_metadata: { name },
      email_confirm: true // Automatically confirm email since email server isn't configured
    });

    if (error) {
      console.log(`Sign up error for ${email}: ${error.message}`);
      return c.json({ error: error.message }, 400);
    }

    return c.json({
      success: true,
      message: 'Account created successfully. You can now sign in.'
    });
  } catch (error) {
    console.log(`Sign up request error: ${error}`);
    return c.json({ error: 'Failed to create account' }, 500);
  }
});

// Get all items with filters
app.get("/make-server-28078c2a/items", async (c) => {
  try {
    const category = c.req.query('category');
    const status = c.req.query('status');
    const search = c.req.query('search');

    const items = await kv.getByPrefix('item:');

    let filtered = items.filter((item: any) => item && !item.deleted);

    if (category && category !== 'all') {
      filtered = filtered.filter((item: any) => item.category === category);
    }

    if (status && status !== 'all') {
      filtered = filtered.filter((item: any) => item.status === status);
    }

    if (search) {
      const searchLower = search.toLowerCase();
      filtered = filtered.filter((item: any) =>
        item.title?.toLowerCase().includes(searchLower) ||
        item.description?.toLowerCase().includes(searchLower) ||
        item.location?.toLowerCase().includes(searchLower)
      );
    }

    // Sort by date, newest first
    filtered.sort((a: any, b: any) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());

    return c.json({ items: filtered });
  } catch (error) {
    console.log(`Error fetching items: ${error}`);
    return c.json({ error: 'Failed to fetch items' }, 500);
  }
});

// Create new item (requires auth)
app.post("/make-server-28078c2a/items", async (c) => {
  try {
    const accessToken = c.req.header('Authorization')?.split(' ')[1];

    const supabase = createClient(
      Deno.env.get('SUPABASE_URL')!,
      Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!
    );

    const { data: { user }, error: authError } = await supabase.auth.getUser(accessToken);

    if (!user?.id) {
      return c.json({ error: 'Unauthorized - please sign in' }, 401);
    }

    const itemData = await c.req.json();
    const itemId = crypto.randomUUID();

    const item = {
      id: itemId,
      ...itemData,
      userId: user.id,
      userEmail: user.email,
      userName: user.user_metadata?.name || 'Anonymous',
      createdAt: new Date().toISOString(),
      resolved: false,
      deleted: false
    };

    await kv.set(`item:${itemId}`, item);

    return c.json({ success: true, item });
  } catch (error) {
    console.log(`Error creating item: ${error}`);
    return c.json({ error: 'Failed to create item' }, 500);
  }
});

// Update item (requires auth and ownership)
app.put("/make-server-28078c2a/items/:id", async (c) => {
  try {
    const accessToken = c.req.header('Authorization')?.split(' ')[1];
    const itemId = c.req.param('id');

    const supabase = createClient(
      Deno.env.get('SUPABASE_URL')!,
      Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!
    );

    const { data: { user }, error: authError } = await supabase.auth.getUser(accessToken);

    if (!user?.id) {
      return c.json({ error: 'Unauthorized - please sign in' }, 401);
    }

    const existingItem = await kv.get(`item:${itemId}`);

    if (!existingItem) {
      return c.json({ error: 'Item not found' }, 404);
    }

    if (existingItem.userId !== user.id) {
      return c.json({ error: 'You can only update your own items' }, 403);
    }

    const updates = await c.req.json();
    const updatedItem = {
      ...existingItem,
      ...updates,
      updatedAt: new Date().toISOString()
    };

    await kv.set(`item:${itemId}`, updatedItem);

    return c.json({ success: true, item: updatedItem });
  } catch (error) {
    console.log(`Error updating item ${c.req.param('id')}: ${error}`);
    return c.json({ error: 'Failed to update item' }, 500);
  }
});

// Delete item (requires auth and ownership)
app.delete("/make-server-28078c2a/items/:id", async (c) => {
  try {
    const accessToken = c.req.header('Authorization')?.split(' ')[1];
    const itemId = c.req.param('id');

    const supabase = createClient(
      Deno.env.get('SUPABASE_URL')!,
      Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!
    );

    const { data: { user }, error: authError } = await supabase.auth.getUser(accessToken);

    if (!user?.id) {
      return c.json({ error: 'Unauthorized - please sign in' }, 401);
    }

    const existingItem = await kv.get(`item:${itemId}`);

    if (!existingItem) {
      return c.json({ error: 'Item not found' }, 404);
    }

    if (existingItem.userId !== user.id) {
      return c.json({ error: 'You can only delete your own items' }, 403);
    }

    // Soft delete
    await kv.set(`item:${itemId}`, { ...existingItem, deleted: true });

    return c.json({ success: true });
  } catch (error) {
    console.log(`Error deleting item ${c.req.param('id')}: ${error}`);
    return c.json({ error: 'Failed to delete item' }, 500);
  }
});

// Get user's items (requires auth)
app.get("/make-server-28078c2a/user/items", async (c) => {
  try {
    const accessToken = c.req.header('Authorization')?.split(' ')[1];

    const supabase = createClient(
      Deno.env.get('SUPABASE_URL')!,
      Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!
    );

    const { data: { user }, error: authError } = await supabase.auth.getUser(accessToken);

    if (!user?.id) {
      return c.json({ error: 'Unauthorized - please sign in' }, 401);
    }

    const allItems = await kv.getByPrefix('item:');
    const userItems = allItems
      .filter((item: any) => item.userId === user.id && !item.deleted)
      .sort((a: any, b: any) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());

    return c.json({ items: userItems });
  } catch (error) {
    console.log(`Error fetching user items: ${error}`);
    return c.json({ error: 'Failed to fetch user items' }, 500);
  }
});

// Upload image to Supabase Storage
app.post("/make-server-28078c2a/upload", async (c) => {
  try {
    const accessToken = c.req.header('Authorization')?.split(' ')[1];

    const supabase = createClient(
      Deno.env.get('SUPABASE_URL')!,
      Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!
    );

    const { data: { user }, error: authError } = await supabase.auth.getUser(accessToken);

    if (!user?.id) {
      return c.json({ error: 'Unauthorized - please sign in' }, 401);
    }

    const formData = await c.req.formData();
    const file = formData.get('file') as File;

    if (!file) {
      return c.json({ error: 'No file provided' }, 400);
    }

    const fileExt = file.name.split('.').pop();
    const fileName = `${user.id}/${crypto.randomUUID()}.${fileExt}`;
    const bucketName = 'make-28078c2a-lost-found-items';

    const arrayBuffer = await file.arrayBuffer();
    const { data, error } = await supabase.storage
      .from(bucketName)
      .upload(fileName, arrayBuffer, {
        contentType: file.type,
        upsert: false
      });

    if (error) {
      console.log(`Upload error: ${error.message}`);
      return c.json({ error: 'Failed to upload image' }, 500);
    }

    // Generate signed URL valid for 1 year
    const { data: urlData } = await supabase.storage
      .from(bucketName)
      .createSignedUrl(fileName, 31536000);

    return c.json({
      success: true,
      url: urlData?.signedUrl,
      path: fileName
    });
  } catch (error) {
    console.log(`Upload request error: ${error}`);
    return c.json({ error: 'Failed to upload image' }, 500);
  }
});

Deno.serve(app.fetch);