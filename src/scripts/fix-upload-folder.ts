/**
 * One-time repair: a malformed .env line made uploads land in a folder such as
 * "public/images max_file_size=5242880" instead of "public/images", so /images/<file>
 * returned 404. This moves those files into public/images and fixes the stored paths.
 *
 *   node dist/scripts/fix-upload-folder.js            (run from the server folder)
 *   node dist/scripts/fix-upload-folder.js --dry-run  (show what would change)
 *
 * Safe to run more than once. Never overwrites a file that already exists.
 */
import fs from "fs";
import mongoose from "mongoose";
import path from "path";

import { DATABASE_URL, IMAGES_DIR } from "../config";
import { UserModel } from "../modules/basic_modules/user/user.model";

const dryRun = process.argv.includes("--dry-run");

async function main() {
  const publicDir = path.resolve(process.cwd(), "public");
  const target = path.resolve(process.cwd(), IMAGES_DIR);
  if (!fs.existsSync(publicDir)) throw new Error(`No "public" folder in ${process.cwd()}. Run this from the server folder.`);
  if (!dryRun) fs.mkdirSync(target, { recursive: true });

  // 1. Move files from any misnamed "images…" folder into public/images.
  const strayDirs = fs
    .readdirSync(publicDir, { withFileTypes: true })
    .filter((d) => d.isDirectory() && d.name.startsWith("images") && d.name !== "images")
    .map((d) => path.join(publicDir, d.name));

  let moved = 0;
  let skipped = 0;
  for (const dir of strayDirs) {
    for (const name of fs.readdirSync(dir)) {
      const from = path.join(dir, name);
      const to = path.join(target, name);
      if (!fs.statSync(from).isFile()) continue;
      if (fs.existsSync(to)) {
        console.log(`  skip (already exists): ${name}`);
        skipped++;
        continue;
      }
      if (!dryRun) fs.renameSync(from, to);
      moved++;
    }
    if (!dryRun && fs.readdirSync(dir).length === 0) fs.rmdirSync(dir);
    console.log(`${dryRun ? "[dry run] " : ""}${path.basename(dir)}: ${moved} moved, ${skipped} skipped`);
  }
  if (!strayDirs.length) console.log("No misnamed upload folders found.");

  // 2. Fix stored profile photo paths that point outside public/images.
  await mongoose.connect(DATABASE_URL as string);
  const users = await UserModel.find({
    "image.path": { $exists: true, $nin: [null, ""], $not: /^public\/images\// },
  }).select("image");
  for (const user of users as any[]) {
    const fileName = path.basename(String(user.image.path).replace(/\\/g, "/"));
    const fixed = `${IMAGES_DIR}/${fileName}`;
    console.log(`${dryRun ? "[dry run] " : ""}user ${user._id}: ${user.image.path} -> ${fixed}`);
    if (!dryRun) {
      await UserModel.updateOne(
        { _id: user._id },
        { $set: { "image.path": fixed, "image.publicFileURL": `/images/${fileName}` } },
      );
    }
  }
  console.log(`${users.length} profile photo path(s) ${dryRun ? "would be fixed" : "fixed"}.`);
  await mongoose.disconnect();
}

main().catch(async (error) => {
  console.error("Failed:", error.message);
  await mongoose.disconnect();
  process.exit(1);
});
