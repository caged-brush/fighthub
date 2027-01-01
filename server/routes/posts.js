// routes/posts.js
import express from "express";
import fs from "fs";
import path from "path";
import { randomUUID } from "node:crypto";
import { uploadFilename, validateMediaFile } from "../middleware/security.js";
import ffmpeg from "fluent-ffmpeg";
import { supabaseAdmin } from "../config/supabase.js"; // admin client

const router = express.Router();

export default function postsRoute(supabase, upload, uploadDir, requireAuth, mediaLimiter) {
  const BUCKETS = {
    images: { name: "images", public: false },
    videos: { name: "videos", public: false },
  };

  // Upload file to Supabase Storage
  async function uploadToStorage(file, bucketKey = "images") {
    const bucket = BUCKETS[bucketKey];
    const filename = uploadFilename(file.mimetype);
    const fileStream = fs.createReadStream(file.path);

    try {
      const { data, error } = await supabaseAdmin.storage
        .from(bucket.name)
        .upload(filename, fileStream, {
          contentType: file.mimetype,
          upsert: false,
        });

      if (error) throw error;

      // Delete local file
      fs.existsSync(file.path) && fs.unlinkSync(file.path);

      if (bucket.public) {
        const { data: publicData } = supabaseAdmin.storage
          .from(bucket.name)
          .getPublicUrl(filename);
        return publicData.publicUrl;
      }

      return `${bucket.name}/${filename}`;
    } catch (err) {
      fs.existsSync(file.path) && fs.unlinkSync(file.path);
      console.error("Supabase upload failed:", err.message || err);
      throw new Error("Supabase upload failed");
    }
  }

  // POST /post
  router.post("/post", requireAuth, mediaLimiter, upload.single("media"), async (req, res) => {
    const user_id = req.user.id;
    const { caption } = req.body;
    if (req.body.user_id && req.body.user_id !== user_id) {
      if (req.file?.path) fs.rmSync(req.file.path, { force: true });
      return res.status(403).json({ error: "Cannot post as another user" });
    }
    if (!req.file) return res.status(400).json({ error: "No media uploaded" });

    const fileType = req.file.mimetype?.split("/")[0] || "image";
    const inputPath = req.file.path;

    try {
      if (!(await validateMediaFile(inputPath, req.file.mimetype))) {
        fs.rmSync(inputPath, { force: true });
        return res.status(400).json({ error: "Invalid media file" });
      }
      // Video handling
      if (fileType === "video") {
        const outputFilename = `${randomUUID()}.mp4`;
        const outputPath = path.join(uploadDir, outputFilename);

        ffmpeg(inputPath, { timeout: 120 })
          .output(outputPath)
          .videoCodec("libx264")
          .audioCodec("aac")
          .on("end", async () => {
            fs.existsSync(inputPath) && fs.unlinkSync(inputPath);

            try {
              const mediaPath = await uploadToStorage(
                { ...req.file, path: outputPath, mimetype: "video/mp4" },
                "videos"
              );
              fs.existsSync(outputPath) && fs.unlinkSync(outputPath);

              const { data, error } = await supabaseAdmin
                .from("posts")
                .insert({
                  user_id,
                  media_url: mediaPath,
                  caption,
                  type: fileType,
                  created_at: new Date().toISOString(),
                })
                .select(
                  `
                  *,
                  users (id, fname, lname, profile_picture_url)
                `
                )
                .single();

              if (error) throw error;
              return res.status(200).json(data);
            } catch (err) {
              console.error("Video upload error:", err);
              return res
                .status(500)
                .json({ error: "Upload failed" });
            }
          })
          .on("error", (err) => {
            console.error("Video processing failed");
            fs.rmSync(inputPath, { force: true });
            fs.rmSync(outputPath, { force: true });
            return res.status(500).json({ error: "Video processing failed" });
          })
          .run();

        return;
      }

      // Handle images & other files
      const mediaPath = await uploadToStorage(req.file, "images");

      const { data, error } = await supabaseAdmin
        .from("posts")
        .insert({
          user_id,
          media_url: mediaPath,
          caption,
          type: fileType,
          created_at: new Date().toISOString(),
        })
        .select(
          `
          *,
          users (id, fname, lname, profile_picture_url)
        `
        )
        .single();

      if (error) throw error;
      return res.status(200).json(data);
    } catch (err) {
      fs.existsSync(inputPath) && fs.unlinkSync(inputPath);
      return res.status(500).json({ error: "Server error" });
    }
  });

  // GET /posts
  router.get("/posts", requireAuth, async (req, res) => {
    try {
      const { user_id } = req.query;
      const page = Number(req.query.page ?? 1);
      const limit = Number(req.query.limit ?? 10);
      if (!Number.isSafeInteger(page) || page < 1 || page > 10000 || !Number.isSafeInteger(limit) || limit < 1 || limit > 50) return res.status(400).json({ error: "Invalid pagination" });
      const start = (page - 1) * limit;
      const end = start + limit - 1;

      let query = supabase
        .from("posts")
        .select(
          `
          *,
          users (id, fname, lname, profile_picture_url)
        `,
          { count: "exact" }
        )
        .order("created_at", { ascending: false })
        .range(start, end);

      if (user_id) query = query.eq("user_id", user_id);

      const { data, error, count } = await query;
      if (error) throw error;

      const posts = Array.isArray(data) ? data : [];

      // Generate URLs
      const postsWithUrls = await Promise.all(
        posts.map(async (post) => {
          if (!post.media_url) return post;

          const bucket =
            post.type === "video" ? BUCKETS.videos : BUCKETS.images;
          let pathInBucket = post.media_url;

          if (!bucket.public) {
            if (pathInBucket.startsWith(`${bucket.name}/`))
              pathInBucket = pathInBucket.slice(bucket.name.length + 1);

            try {
              const { data: signedData, error: signedError } =
                await supabaseAdmin.storage
                  .from(bucket.name)
                  .createSignedUrl(pathInBucket, 60 * 60);

              if (signedError || !signedData?.signedUrl)
                return {
                  ...post,
                  media_signed_url: null,
                };

              return { ...post, media_signed_url: signedData.signedUrl };
            } catch (e) {
              console.error("Signed URL generation failed", e);
              return { ...post, media_signed_url: null };
            }
          } else {
            // public bucket
            return { ...post, media_signed_url: post.media_url };
          }
        })
      );

      return res.json({
        posts: postsWithUrls,
        total: count || 0,
        pages: Math.ceil((count || 0) / limit),
        currentPage: Number(page),
      });
    } catch (err) {
      console.error("GET /posts error:", err);
      return res.status(500).json({ error: "Server error" });
    }
  });

  // DELETE /posts/:id
  router.delete("/posts/:id", requireAuth, async (req, res) => {
    try {
      const { data: post, error: fetchError } = await supabaseAdmin
        .from("posts")
        .select("media_url, type")
        .eq("id", req.params.id)
        .eq("user_id", req.user.id)
        .maybeSingle();

      if (fetchError) throw fetchError;
      if (!post) return res.status(404).json({ error: "Post not found" });

      if (post?.media_url) {
        const bucket = post.type === "video" ? BUCKETS.videos : BUCKETS.images;
        let pathInBucket = post.media_url;

        if (pathInBucket.startsWith(`${bucket.name}/`))
          pathInBucket = pathInBucket.slice(bucket.name.length + 1);

        await supabaseAdmin.storage.from(bucket.name).remove([pathInBucket]);
      }

      const { error: delError } = await supabaseAdmin
        .from("posts")
        .delete()
        .eq("id", req.params.id)
        .eq("user_id", req.user.id);

      if (delError) throw delError;

      return res.json({ message: "Post deleted successfully" });
    } catch (err) {
      console.error("DELETE /posts/:id error:", err);
      return res.status(500).json({ error: "Server error" });
    }
  });

  return router;
}
