import { useState, useEffect, useRef } from "react";
import { Trophy, Upload, Plus, ArrowLeft, Calendar, User, Loader2, X, ImageOff, Search, Camera, Mail, CheckCircle2, Trash2, Pencil, Check, Medal, Scroll, MapPin, MessageCircle, Flag, LogIn, LogOut, ShieldCheck } from "lucide-react";
import exifr from "exifr";
import { MapContainer, TileLayer, Marker, Popup, useMap } from "react-leaflet";
import L from "leaflet";
import "leaflet/dist/leaflet.css";

// Leaflet's default marker icon references image paths that don't resolve
// correctly through Vite's bundler — point them at the CDN copies instead.
delete L.Icon.Default.prototype._getIconUrl;
L.Icon.Default.mergeOptions({
  iconRetinaUrl: "https://unpkg.com/leaflet@1.9.4/dist/images/marker-icon-2x.png",
  iconUrl: "https://unpkg.com/leaflet@1.9.4/dist/images/marker-icon.png",
  shadowUrl: "https://unpkg.com/leaflet@1.9.4/dist/images/marker-shadow.png",
});
import { supabase } from "./supabaseClient";

const DEFAULT_CATEGORIES = [
  "Strongest Pint Drunk",
  "Most Northern Pint Drunk",
  "Most Southern Pint Drunk",
  "Lowest Altitude Pint Drunk",
  "Highest Altitude Pint Drunk",
  "Coldest Pint Drunk",
  "Fastest Pint Drunk",
];

const REACTIONS = [
  { key: "thumbsup", emoji: "👍" },
  { key: "laughing", emoji: "😂" },
  { key: "shocked", emoji: "😲" },
  { key: "cheers", emoji: "🍻" },
  { key: "fire", emoji: "🔥" },
];

function emptyReactions() {
  return REACTIONS.reduce((acc, r) => ({ ...acc, [r.key]: 0 }), {});
}

async function extractPhotoGPS(file) {
  try {
    const gps = await exifr.gps(file);
    if (gps && typeof gps.latitude === "number" && typeof gps.longitude === "number") {
      return { latitude: gps.latitude, longitude: gps.longitude };
    }
  } catch {
    // no EXIF data, unsupported format, or it was stripped — just fall back silently
  }
  return null;
}

function resizeImage(file, maxDim = 900, quality = 0.75) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error("Could not read file"));
    reader.onload = () => {
      const img = new Image();
      img.onerror = () => reject(new Error("Could not load image"));
      img.onload = () => {
        let { width, height } = img;
        if (width > height && width > maxDim) {
          height = Math.round((height * maxDim) / width);
          width = maxDim;
        } else if (height > maxDim) {
          width = Math.round((width * maxDim) / height);
          height = maxDim;
        }
        const canvas = document.createElement("canvas");
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext("2d");
        ctx.drawImage(img, 0, 0, width, height);
        resolve(canvas.toDataURL("image/jpeg", quality));
      };
      img.src = reader.result;
    };
    reader.readAsDataURL(file);
  });
}

// Wording only. The delay itself is enforced in the database (see
// supabase-schema-location-privacy-1-views.sql) - change both together.
const LOCATION_DELAY_DAYS = 14;

const POSTING_RULES = [
  "You must be 18 or over. Anyone can browse, but you need a free account to post, react or comment.",
  "Be honest — records should be genuine, not made up for a laugh.",
  "Include a real photo as evidence, not a stock image or someone else's photo.",
  "Keep descriptions and photos appropriate — nothing offensive, cruel, or NSFW.",
  "Records and comments should stay good-natured. No targeting or embarrassing other members without their consent.",
  "See something that breaks the rules? Tap the flag on a post to report it. Moderators can remove posts and comments.",
  "Drink responsibly — this is meant to be fun, not a reason to overdo it.",
  `Location privacy: if your photo contains GPS data, or you choose to share your location, the exact coordinates are saved. To protect people, locations stay hidden for the first ${LOCATION_DELAY_DAYS} days after a post, then show publicly as a map pin. Do not share a location at or near your home. Any signed-in member can remove a location from a record at any time.`,
];

const RECORD_RULES = [
  "A record must be about a pint or pint-drinking (strength, location, temperature, altitude, speed, and so on).",
  "Records are about how, where and when you drank, not how good or rare the beer is.",
  "If your claim depends on the beer (like \"strongest pint\"), say which beer, and its strength, in your description.",
  "New submissions become the current holder for that category — the previous holder moves into the past holders list automatically.",
  "You can create a brand new category if yours doesn't fit an existing one.",
  "Records can be beaten at any time by a better submission in the same category — that's the whole point.",
  "Anyone can react to a record with an emoji, but be a good sport about it.",
];

function formatDate(iso) {
  try {
    return new Date(iso).toLocaleDateString(undefined, {
      year: "numeric",
      month: "short",
      day: "numeric",
    });
  } catch {
    return iso;
  }
}

function isMobileDevice() {
  if (typeof navigator === "undefined") return false;
  return /Mobi|Android|iPhone|iPad|iPod/i.test(navigator.userAgent);
}

function levenshtein(a, b) {
  const m = a.length;
  const n = b.length;
  const dp = Array.from({ length: m + 1 }, (_, i) => [i, ...Array(n).fill(0)]);
  for (let j = 0; j <= n; j++) dp[0][j] = j;
  for (let i = 1; i <= m; i++) {
    for (let j = 1; j <= n; j++) {
      dp[i][j] =
        a[i - 1] === b[j - 1]
          ? dp[i - 1][j - 1]
          : 1 + Math.min(dp[i - 1][j - 1], dp[i - 1][j], dp[i][j - 1]);
    }
  }
  return dp[m][n];
}

function findSimilarCategory(input, categories) {
  const clean = input.trim().toLowerCase();
  if (!clean) return null;
  let best = null;
  let bestScore = 0;
  for (const cat of categories) {
    const catClean = cat.toLowerCase();
    if (catClean === clean) continue; // exact match isn't a "similar" warning, it's just the same one
    const maxLen = Math.max(clean.length, catClean.length, 1);
    const score = 1 - levenshtein(clean, catClean) / maxLen;
    if (score > bestScore) {
      bestScore = score;
      best = cat;
    }
  }
  return bestScore >= 0.55 ? best : null;
}

export default function App() {
  const [categories, setCategories] = useState([]);
  const [recordsByCategory, setRecordsByCategory] = useState({});
  const [legends, setLegends] = useState([]);
  const [commentsByRecord, setCommentsByRecord] = useState({});
  const [commentsByLegend, setCommentsByLegend] = useState({});
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [session, setSession] = useState(null);
  const [profile, setProfile] = useState(null);
  const [authReady, setAuthReady] = useState(false);
  const [authNotice, setAuthNotice] = useState("");
  const [reports, setReports] = useState([]);
  const authReturnRef = useRef("home");
  const [view, setView] = useState(() => {
    try {
      return localStorage.getItem("hasSeenRules") === "true" ? "home" : "rules";
    } catch {
      return "home";
    }
  });

  const username = profile?.username ?? null;
  const currentUserId = session?.user?.id ?? null;
  const isModerator = !!profile?.is_moderator;

  // Send a signed-out visitor to the sign-in page, remembering where they were.
  function requireAuth(message) {
    if (session) return true;
    authReturnRef.current = view === "auth" ? "home" : view;
    setAuthNotice(message || "Sign in to do that.");
    setView("auth");
    return false;
  }

  // Keep track of who is signed in.
  useEffect(() => {
    let active = true;
    supabase.auth.getSession().then(({ data }) => {
      if (!active) return;
      setSession(data.session);
      setAuthReady(true);
    });
    const { data: sub } = supabase.auth.onAuthStateChange((event, newSession) => {
      setSession(newSession);
      if (event === "PASSWORD_RECOVERY") setView("resetPassword");
      if (event === "SIGNED_IN") setView((v) => (v === "auth" ? authReturnRef.current : v));
    });
    return () => {
      active = false;
      sub.subscription.unsubscribe();
    };
  }, []);

  // Look up the signed-in person's profile (username, moderator or not).
  useEffect(() => {
    const uid = session?.user?.id;
    if (!uid) {
      setProfile(null);
      return;
    }
    let active = true;
    supabase
      .from("profiles")
      .select("username, is_moderator")
      .eq("id", uid)
      .maybeSingle()
      .then(({ data }) => {
        if (active) setProfile(data || null);
      });
    return () => {
      active = false;
    };
  }, [session?.user?.id]);

  // Moderators also load the list of open reports.
  useEffect(() => {
    if (!isModerator) {
      setReports([]);
      return;
    }
    loadReports();
  }, [isModerator]);
  const [selectedCategory, setSelectedCategory] = useState(null);
  const [selectedProfileName, setSelectedProfileName] = useState(null);
  const [profileBackView, setProfileBackView] = useState("home");
  const [searchQuery, setSearchQuery] = useState("");
  const [unsubscribeState, setUnsubscribeState] = useState(null); // null | "working" | "done" | "error"
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState("");
  const fileInputRef = useRef(null);

  const [form, setForm] = useState({
    categoryChoice: "",
    newCategory: "",
    title: "",
    holderName: "",
    holderEmail: "",
    description: "",
    locationLabel: "",
    latitude: null,
    longitude: null,
    locationFromPhoto: false,
    photo: null,
    photoPreview: null,
  });
  const [photoProcessing, setPhotoProcessing] = useState(false);

  useEffect(() => {
    loadAll();
    const token = new URLSearchParams(window.location.search).get("unsubscribe");
    if (token) {
      setUnsubscribeState("working");
      supabase
        .rpc("unsubscribe", { p_token: token })
        .then(({ error }) => setUnsubscribeState(error ? "error" : "done"));
    }
  }, []);

  async function loadAll() {
    setLoading(true);
    setLoadError("");
    try {
      const { data: cats, error: catErr } = await supabase
        .from("categories")
        .select("name")
        .order("created_at", { ascending: true });
      if (catErr) throw catErr;

      const { data: recs, error: recErr } = await supabase
        .from("records_public")
        .select("id, category, title, holder_name, description, photo, reactions, created_at, has_location, location_visible_from, location_label, latitude, longitude, user_id")
        .order("created_at", { ascending: false });
      if (recErr) throw recErr;

      let categoryNames = (cats || []).map((c) => c.name);
      if (categoryNames.length === 0) {
        // First run: seed default categories
        await supabase.from("categories").insert(DEFAULT_CATEGORIES.map((name) => ({ name })));
        categoryNames = DEFAULT_CATEGORIES;
      }

      const grouped = {};
      (recs || []).forEach((row) => {
        const entry = {
          id: row.id,
          category: row.category,
          title: row.title,
          holderName: row.holder_name,
          description: row.description,
          photo: row.photo,
          date: row.created_at,
          reactions: row.reactions || emptyReactions(),
          locationLabel: row.location_label,
          latitude: row.latitude,
          longitude: row.longitude,
          hasLocation: row.has_location,
          locationVisibleFrom: row.location_visible_from,
          userId: row.user_id,
        };
        grouped[row.category] = grouped[row.category] || [];
        grouped[row.category].push(entry);
      });

      setCategories(categoryNames);
      setRecordsByCategory(grouped);

      const { data: legendRows, error: legendErr } = await supabase
        .from("legends_public")
        .select("*")
        .order("created_at", { ascending: false });
      if (!legendErr) {
        setLegends(legendRows || []);
      }

      const { data: commentRows, error: commentErr } = await supabase
        .from("comments")
        .select("*")
        .order("created_at", { ascending: true });
      if (!commentErr) {
        const groupedComments = {};
        const groupedLegendComments = {};
        (commentRows || []).forEach((c) => {
          if (c.record_id) {
            groupedComments[c.record_id] = groupedComments[c.record_id] || [];
            groupedComments[c.record_id].push(c);
          } else if (c.legend_id) {
            groupedLegendComments[c.legend_id] = groupedLegendComments[c.legend_id] || [];
            groupedLegendComments[c.legend_id].push(c);
          }
        });
        setCommentsByRecord(groupedComments);
        setCommentsByLegend(groupedLegendComments);
      }
    } catch (e) {
      setLoadError(
        "Couldn't connect to the database. Check your Supabase URL/key in .env are correct and the tables exist."
      );
    } finally {
      setLoading(false);
    }
  }

  function openSubmit(presetCategory) {
    setForm({
      categoryChoice: presetCategory || "",
      newCategory: "",
      title: "",
      holderName: "",
      holderEmail: "",
      description: "",
      locationLabel: "",
      latitude: null,
      longitude: null,
      locationFromPhoto: false,
      photo: null,
      photoPreview: null,
    });
    setSaveError("");
    setView("submit");
  }

  function openProfile(name) {
    setSelectedProfileName(name);
    setProfileBackView(view);
    setView("profile");
  }

  function handleUseLocation(onResult, onError) {
    if (!navigator.geolocation) {
      onError("Location isn't available on this device/browser.");
      return;
    }
    navigator.geolocation.getCurrentPosition(
      (position) => {
        onResult(position.coords.latitude, position.coords.longitude);
      },
      () => {
        onError("Couldn't get your location — you may need to allow location access.");
      },
      { enableHighAccuracy: true, timeout: 10000 }
    );
  }

  async function handlePhotoChange(e) {
    const file = e.target.files && e.target.files[0];
    if (!file) return;
    setPhotoProcessing(true);
    try {
      const [dataUrl, gps] = await Promise.all([resizeImage(file), extractPhotoGPS(file)]);
      setForm((f) => ({
        ...f,
        photo: dataUrl,
        photoPreview: dataUrl,
        // Only auto-fill from the photo if the person hasn't already set a
        // location manually (e.g. via "use my current location").
        latitude: f.latitude ?? gps?.latitude ?? null,
        longitude: f.longitude ?? gps?.longitude ?? null,
        locationFromPhoto: f.latitude == null ? !!gps : f.locationFromPhoto,
      }));
    } catch {
      setSaveError("Couldn't process that image, try a different photo.");
    } finally {
      setPhotoProcessing(false);
    }
  }

  async function handleSubmitRecord(e) {
    e.preventDefault();
    if (!requireAuth("Sign in to post a record.")) return;
    const category = (form.newCategory.trim() || form.categoryChoice).trim();
    if (!category || !form.title.trim() || !username || !form.description.trim() || !form.photo) {
      setSaveError("Fill in every field and add a photo before submitting.");
      return;
    }
    setSaving(true);
    setSaveError("");
    try {
      if (!categories.includes(category)) {
        // 23505 just means someone created the same category a moment ago - fine.
        const { error: catInsertErr } = await supabase.from("categories").insert({ name: category });
        if (catInsertErr && catInsertErr.code !== "23505") throw catInsertErr;
      }

      const { error: recErr } = await supabase.from("records").insert({
        category,
        title: form.title.trim(),
        holder_name: username,
        holder_email: form.holderEmail.trim() || null,
        description: form.description.trim(),
        photo: form.photo,
        reactions: emptyReactions(),
        location_label: form.locationLabel.trim() || null,
        latitude: form.latitude,
        longitude: form.longitude,
      });
      if (recErr) throw recErr;

      await loadAll();
      setSelectedCategory(category);
      setView("category");
    } catch {
      setSaveError("Something went wrong saving the record. Try again.");
    } finally {
      setSaving(false);
    }
  }

  async function handleReact(category, entryId, key) {
    if (!requireAuth("Sign in to react.")) return;
    const entries = recordsByCategory[category] || [];
    const entry = entries.find((e) => e.id === entryId);
    if (!entry) return;
    const nextReactions = { ...emptyReactions(), ...entry.reactions, [key]: (entry.reactions[key] || 0) + 1 };

    // optimistic update
    setRecordsByCategory((prev) => ({
      ...prev,
      [category]: prev[category].map((e) => (e.id === entryId ? { ...e, reactions: nextReactions } : e)),
    }));

    const { error } = await supabase.rpc("add_record_reaction", { p_id: entryId, p_key: key });
    if (error) {
      // revert on failure
      setRecordsByCategory((prev) => ({
        ...prev,
        [category]: prev[category].map((e) => (e.id === entryId ? entry : e)),
      }));
    }
  }

  async function handleDelete(category, entryId) {
    if (!window.confirm("Delete this record permanently? This can't be undone.")) return;

    const previousEntries = recordsByCategory[category] || [];
    const previousCategories = categories;
    const wasViewing = view === "category" && selectedCategory === category;
    // Deleting the last record removes the category too (the database does the
    // same). If any records are left, the category stays.
    const nowEmpty = previousEntries.filter((e) => e.id !== entryId).length === 0;

    setRecordsByCategory((prev) => ({
      ...prev,
      [category]: prev[category].filter((e) => e.id !== entryId),
    }));
    if (nowEmpty) {
      setCategories((prev) => prev.filter((c) => c !== category));
      if (wasViewing) setView("home");
    }

    const { data, error } = await supabase.from("records").delete().eq("id", entryId).select("id");
    if (error || !data || data.length === 0) {
      setRecordsByCategory((prev) => ({ ...prev, [category]: previousEntries }));
      if (nowEmpty) {
        setCategories(previousCategories);
        if (wasViewing) setView("category");
      }
      alert(error ? "Couldn't delete that record. Try again." : "You can only delete your own records.");
    }
  }

  async function handleRenameCategory(oldName, newNameRaw) {
    const newName = newNameRaw.trim();
    if (!newName || newName === oldName) return { ok: true };

    if (categories.some((c) => c !== oldName && c.toLowerCase() === newName.toLowerCase())) {
      return { ok: false, message: "A category with that name already exists." };
    }

    const previousCategories = categories;
    const previousRecords = recordsByCategory;

    // optimistic update
    setCategories((prev) => prev.map((c) => (c === oldName ? newName : c)));
    setRecordsByCategory((prev) => {
      const next = { ...prev };
      const entries = (next[oldName] || []).map((e) => ({ ...e, category: newName }));
      delete next[oldName];
      next[newName] = entries;
      return next;
    });
    if (selectedCategory === oldName) setSelectedCategory(newName);

    const { error: catErr } = await supabase.from("categories").update({ name: newName }).eq("name", oldName);
    const { error: recErr } = await supabase.from("records").update({ category: newName }).eq("category", oldName);

    if (catErr || recErr) {
      setCategories(previousCategories);
      setRecordsByCategory(previousRecords);
      if (selectedCategory === newName) setSelectedCategory(oldName);
      return { ok: false, message: "Couldn't save the rename. Try again." };
    }
    return { ok: true };
  }

  async function handleAddLegend(legend) {
    if (!requireAuth("Sign in to add a legend.")) return { ok: false, message: "Sign in first." };
    const { error } = await supabase.from("legends").insert(legend);
    if (error) return { ok: false, message: "Couldn't save that legend. Try again." };
    // Re-read through the privacy view so the new legend appears with its location hidden.
    const { data: rows } = await supabase
      .from("legends_public")
      .select("*")
      .order("created_at", { ascending: false });
    if (rows) setLegends(rows);
    return { ok: true };
  }

  // Any signed-in member can remove a location from a record or legend.
  async function handleRemoveLocation(category, entryId) {
    if (!requireAuth("Sign in to remove a location.")) return;
    if (!window.confirm("Remove the location from this record? This can't be undone.")) return;
    const { error } = await supabase.rpc("remove_location", { p_kind: "record", p_id: entryId });
    if (error) {
      alert("Couldn't remove the location. Try again.");
      return;
    }
    setRecordsByCategory((prev) => ({
      ...prev,
      [category]: prev[category].map((e) =>
        e.id === entryId ? { ...e, latitude: null, longitude: null, locationLabel: null, hasLocation: false } : e
      ),
    }));
  }

  async function handleRemoveLegendLocation(legendId) {
    if (!requireAuth("Sign in to remove a location.")) return;
    if (!window.confirm("Remove the location from this legend? This can't be undone.")) return;
    const { error } = await supabase.rpc("remove_location", { p_kind: "legend", p_id: legendId });
    if (error) {
      alert("Couldn't remove the location. Try again.");
      return;
    }
    setLegends((prev) =>
      prev.map((l) =>
        l.id === legendId ? { ...l, latitude: null, longitude: null, location_label: null, has_location: false } : l
      )
    );
  }

  async function handleDeleteLegend(id) {
    if (!window.confirm("Delete this legend permanently? This can't be undone.")) return;
    const previous = legends;
    setLegends((prev) => prev.filter((l) => l.id !== id));
    const { data, error } = await supabase.from("legends").delete().eq("id", id).select("id");
    if (error || !data || data.length === 0) {
      setLegends(previous);
      alert(error ? "Couldn't delete that legend. Try again." : "You can only delete your own legends.");
    }
  }

  async function handleReactLegend(legendId, key) {
    if (!requireAuth("Sign in to react.")) return;
    const legend = legends.find((l) => l.id === legendId);
    if (!legend) return;
    const nextReactions = { ...emptyReactions(), ...legend.reactions, [key]: (legend.reactions?.[key] || 0) + 1 };

    setLegends((prev) => prev.map((l) => (l.id === legendId ? { ...l, reactions: nextReactions } : l)));

    const { error } = await supabase.rpc("add_legend_reaction", { p_id: legendId, p_key: key });
    if (error) {
      setLegends((prev) => prev.map((l) => (l.id === legendId ? legend : l)));
    }
  }

  async function handleAddLegendComment(legendId, commenterName, commentText) {
    if (!requireAuth("Sign in to comment.")) return { ok: false };
    const { data, error } = await supabase
      .from("comments")
      .insert({ legend_id: legendId, commenter_name: commenterName, comment_text: commentText })
      .select()
      .single();
    if (error) return { ok: false };
    setCommentsByLegend((prev) => ({
      ...prev,
      [legendId]: [...(prev[legendId] || []), data],
    }));
    return { ok: true };
  }

  async function handleDeleteLegendComment(legendId, commentId) {
    if (!window.confirm("Delete this comment?")) return;
    const previous = commentsByLegend[legendId] || [];
    setCommentsByLegend((prev) => ({
      ...prev,
      [legendId]: prev[legendId].filter((c) => c.id !== commentId),
    }));
    const { data, error } = await supabase.from("comments").delete().eq("id", commentId).select("id");
    if (error || !data || data.length === 0) {
      setCommentsByLegend((prev) => ({ ...prev, [legendId]: previous }));
      alert(error ? "Couldn't delete that comment. Try again." : "You can only delete your own comments.");
    }
  }

  async function handleAddComment(recordId, commenterName, commentText) {
    if (!requireAuth("Sign in to comment.")) return { ok: false };
    const { data, error } = await supabase
      .from("comments")
      .insert({ record_id: recordId, commenter_name: commenterName, comment_text: commentText })
      .select()
      .single();
    if (error) return { ok: false };
    setCommentsByRecord((prev) => ({
      ...prev,
      [recordId]: [...(prev[recordId] || []), data],
    }));
    return { ok: true };
  }

  async function handleDeleteComment(recordId, commentId) {
    if (!window.confirm("Delete this comment?")) return;
    const previous = commentsByRecord[recordId] || [];
    setCommentsByRecord((prev) => ({
      ...prev,
      [recordId]: prev[recordId].filter((c) => c.id !== commentId),
    }));
    const { data, error } = await supabase.from("comments").delete().eq("id", commentId).select("id");
    if (error || !data || data.length === 0) {
      setCommentsByRecord((prev) => ({ ...prev, [recordId]: previous }));
      alert(error ? "Couldn't delete that comment. Try again." : "You can only delete your own comments.");
    }
  }

  async function handleSignOut() {
    await supabase.auth.signOut();
    setView("home");
  }

  // Reports: any signed-in member can flag a post; moderators review them.
  async function handleReport(targetType, targetId, reason, details) {
    if (!requireAuth("Sign in to report a post.")) return "auth";
    const { error } = await supabase
      .from("reports")
      .insert({ target_type: targetType, target_id: targetId, reason, details: details || null });
    if (!error) return "ok";
    return error.code === "23505" ? "duplicate" : "error";
  }

  async function loadReports() {
    const { data, error } = await supabase
      .from("reports")
      .select("*")
      .eq("resolved", false)
      .order("created_at", { ascending: false });
    if (!error) setReports(data || []);
  }

  // Mark every open report about the same post as dealt with.
  async function resolveReportsFor(report) {
    const { error } = await supabase
      .from("reports")
      .update({ resolved: true })
      .eq("target_type", report.target_type)
      .eq("target_id", report.target_id);
    if (!error) {
      setReports((prev) => prev.filter((r) => !(r.target_type === report.target_type && r.target_id === report.target_id)));
    }
  }

  async function handleModerationDelete(report) {
    if (!window.confirm("Delete this post permanently? This can't be undone.")) return;
    const table = report.target_type === "record" ? "records" : report.target_type === "legend" ? "legends" : "comments";
    const { error } = await supabase.from(table).delete().eq("id", report.target_id);
    if (error) {
      alert("Couldn't delete that post. Try again.");
      return;
    }
    const id = report.target_id;
    if (report.target_type === "record") {
      // If that was the last record in its category, the category goes too.
      const emptied = Object.entries(recordsByCategory).find(
        ([, entries]) => entries.some((e) => e.id === id) && entries.every((e) => e.id === id)
      );
      if (emptied) setCategories((prev) => prev.filter((c) => c !== emptied[0]));
      setRecordsByCategory((prev) => {
        const next = {};
        Object.entries(prev).forEach(([cat, entries]) => {
          next[cat] = entries.filter((e) => e.id !== id);
        });
        return next;
      });
    } else if (report.target_type === "legend") {
      setLegends((prev) => prev.filter((l) => l.id !== id));
    } else {
      const dropComment = (map) => {
        const next = {};
        Object.entries(map).forEach(([key, list]) => {
          next[key] = list.filter((c) => c.id !== id);
        });
        return next;
      };
      setCommentsByRecord(dropComment);
      setCommentsByLegend(dropComment);
    }
    await resolveReportsFor(report);
  }

  if (unsubscribeState === "working" || unsubscribeState === "done" || unsubscribeState === "error") {
    return (
      <div className="max-w-md mx-auto p-6 text-center mt-16">
        {unsubscribeState === "working" && (
          <p className="text-neutral-500 flex items-center justify-center gap-2">
            <Loader2 className="animate-spin" size={18} /> Unsubscribing...
          </p>
        )}
        {unsubscribeState === "done" && (
          <>
            <CheckCircle2 className="mx-auto text-green-600 mb-2" size={32} />
            <p className="text-neutral-700">You've been unsubscribed from email updates.</p>
          </>
        )}
        {unsubscribeState === "error" && (
          <p className="text-red-600">Couldn't find that subscription — it may already be removed.</p>
        )}
        <a href={window.location.pathname} className="text-amber-700 text-sm hover:underline mt-4 inline-block">
          Back to the site
        </a>
      </div>
    );
  }

  if (loading) {
    return (
      <div className="flex items-center justify-center py-24 text-neutral-500 gap-2">
        <Loader2 className="animate-spin" size={20} />
        <span>Loading records...</span>
      </div>
    );
  }

  return (
    <div className="max-w-3xl mx-auto p-4 font-sans">
      <header className="mb-4 pb-4 border-b border-amber-200">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <button className="flex items-center gap-2 text-left" onClick={() => setView("home")}>
            <div className="bg-amber-800 text-amber-50 rounded-full p-2 flex-shrink-0">
              <Trophy size={22} />
            </div>
            <div>
              <h1 className="text-lg sm:text-xl font-bold text-amber-950 leading-tight">Hold my Pint</h1>
              <p className="text-xs text-amber-700">Pint records worth bragging about</p>
            </div>
          </button>
          {view !== "submit" &&
            view !== "subscribe" &&
            view !== "rules" &&
            view !== "addLegend" &&
            view !== "auth" &&
            view !== "resetPassword" && (
            <div className="flex items-center gap-2 flex-shrink-0 flex-wrap">
              {authReady &&
                (session ? (
                  <>
                    {username && (
                      <button
                        onClick={() => openProfile(username)}
                        title="Your profile"
                        className="flex items-center gap-1 text-xs text-neutral-600 hover:text-amber-800 px-2 py-2"
                      >
                        <User size={14} /> {username}
                        {isModerator && <ShieldCheck size={13} className="text-amber-700" title="Moderator" />}
                      </button>
                    )}
                    <button
                      onClick={handleSignOut}
                      title="Sign out"
                      className="flex items-center gap-1 text-xs text-neutral-500 hover:text-red-600 px-1 py-2"
                    >
                      <LogOut size={14} /> Sign out
                    </button>
                  </>
                ) : (
                  <button
                    onClick={() => requireAuth("Sign in or create an account to post, react and comment.")}
                    className="flex items-center gap-1 text-sm text-amber-800 hover:underline px-2 py-2"
                  >
                    <LogIn size={15} /> Sign in
                  </button>
                ))}
              <button
                onClick={() => setView("subscribe")}
                className="flex items-center gap-1 border border-amber-300 text-amber-800 hover:bg-amber-50 px-3 py-2 rounded-lg text-sm font-medium transition"
              >
                <Mail size={16} /> Get updates
              </button>
              <button
                onClick={() => {
                  if (!requireAuth("Sign in to post a record.")) return;
                  openSubmit(view === "category" ? selectedCategory : "");
                }}
                className="flex items-center gap-1 bg-amber-800 hover:bg-amber-900 text-white px-3 py-2 rounded-lg text-sm font-medium transition"
              >
                <Plus size={16} /> New record
              </button>
            </div>
          )}
        </div>

        {(view === "home" || view === "category" || view === "legends" || view === "leaderboard" || view === "map" || view === "moderation") && (
          <nav className="flex gap-1 mt-4 -mb-4 border-b border-amber-100 overflow-x-auto">
            {[
              { key: "home", label: "Records", icon: Trophy, matches: ["home", "category"] },
              { key: "legends", label: "Legends", icon: Scroll, matches: ["legends"] },
              { key: "leaderboard", label: "Leaderboard", icon: Medal, matches: ["leaderboard"] },
              { key: "map", label: "Map", icon: MapPin, matches: ["map"] },
              ...(isModerator
                ? [
                    {
                      key: "moderation",
                      label: reports.length > 0 ? `Moderation (${reports.length})` : "Moderation",
                      icon: ShieldCheck,
                      matches: ["moderation"],
                    },
                  ]
                : []),
            ].map((tab) => {
              const isActive = tab.matches.includes(view);
              const Icon = tab.icon;
              return (
                <button
                  key={tab.key}
                  onClick={() => setView(tab.key)}
                  className={`flex items-center gap-1.5 px-3 py-2 text-sm font-medium border-b-2 transition ${
                    isActive
                      ? "border-amber-800 text-amber-900"
                      : "border-transparent text-neutral-500 hover:text-amber-700"
                  }`}
                >
                  <Icon size={15} /> {tab.label}
                </button>
              );
            })}
          </nav>
        )}
      </header>

      {loadError && (
        <div className="mb-4 text-sm bg-red-50 text-red-700 border border-red-200 rounded-lg px-3 py-2">
          {loadError}
        </div>
      )}

      {view === "home" && (
        <HomeView
          categories={[...categories].sort((a, b) => {
            const aTime = recordsByCategory[a]?.[0] ? new Date(recordsByCategory[a][0].date).getTime() : 0;
            const bTime = recordsByCategory[b]?.[0] ? new Date(recordsByCategory[b][0].date).getTime() : 0;
            return bTime - aTime;
          })}
          records={recordsByCategory}
          searchQuery={searchQuery}
          setSearchQuery={setSearchQuery}
          onSelect={(cat) => {
            setSelectedCategory(cat);
            setView("category");
          }}
        />
      )}

      {view === "category" && selectedCategory && (
        <CategoryView
          category={selectedCategory}
          entries={recordsByCategory[selectedCategory] || []}
          onBack={() => setView("home")}
          onNewRecord={() => openSubmit(selectedCategory)}
          onReact={handleReact}
          onDelete={handleDelete}
          onRename={handleRenameCategory}
          commentsByRecord={commentsByRecord}
          onAddComment={handleAddComment}
          onDeleteComment={handleDeleteComment}
          onOpenProfile={openProfile}
          username={username}
          onRemoveLocation={handleRemoveLocation}
          currentUserId={currentUserId}
          isModerator={isModerator}
          onReport={handleReport}
          onRequireAuth={(msg) => requireAuth(typeof msg === "string" ? msg : "Sign in to continue.")}
        />
      )}

      {view === "legends" && (
        <LegendsView
          legends={legends}
          onBack={() => setView("home")}
          onAdd={() => {
            if (requireAuth("Sign in to add a legend.")) setView("addLegend");
          }}
          onDelete={handleDeleteLegend}
          onReact={handleReactLegend}
          commentsByLegend={commentsByLegend}
          onAddComment={handleAddLegendComment}
          onDeleteComment={handleDeleteLegendComment}
          onOpenProfile={openProfile}
          username={username}
          onRemoveLocation={handleRemoveLegendLocation}
          currentUserId={currentUserId}
          isModerator={isModerator}
          onReport={handleReport}
          onRequireAuth={(msg) => requireAuth(typeof msg === "string" ? msg : "Sign in to continue.")}
        />
      )}

      {view === "addLegend" && !session && (
        <SignInPrompt message="Sign in to add a legend." onSignIn={() => requireAuth("Sign in to add a legend.")} />
      )}

      {view === "addLegend" && session && (
        <AddLegendView
          onCancel={() => setView("legends")}
          onSubmit={handleAddLegend}
          onDone={() => setView("legends")}
          onUseLocation={handleUseLocation}
        />
      )}

      {view === "leaderboard" && (
        <LeaderboardView records={recordsByCategory} onBack={() => setView("home")} onOpenProfile={openProfile} />
      )}

      {view === "map" && (
        <MapView
          records={recordsByCategory}
          legends={legends}
          onOpenCategory={(cat) => {
            setSelectedCategory(cat);
            setView("category");
          }}
        />
      )}

      {view === "profile" && (
        <ProfileView
          name={selectedProfileName}
          records={recordsByCategory}
          legends={legends}
          onBack={() => setView(profileBackView)}
          onOpenCategory={(cat) => {
            setSelectedCategory(cat);
            setView("category");
          }}
        />
      )}

      {view === "rules" && (
        <RulesView
          onContinue={() => {
            try {
              localStorage.setItem("hasSeenRules", "true");
            } catch {
              // ignore storage errors, just proceed
            }
            setView("home");
          }}
        />
      )}

      {view === "auth" && <AuthView notice={authNotice} onCancel={() => setView(authReturnRef.current)} />}

      {view === "resetPassword" && <ResetPasswordView onDone={() => setView("home")} />}

      {view === "moderation" && isModerator && (
        <ModerationView
          reports={reports}
          records={recordsByCategory}
          legends={legends}
          commentsByRecord={commentsByRecord}
          commentsByLegend={commentsByLegend}
          onDeleteTarget={handleModerationDelete}
          onDismiss={resolveReportsFor}
        />
      )}

      {view === "subscribe" && <SubscribeView onCancel={() => setView(selectedCategory ? "category" : "home")} />}

      {view === "submit" && !session && (
        <SignInPrompt message="Sign in to post a record." onSignIn={() => requireAuth("Sign in to post a record.")} />
      )}

      {view === "submit" && session && (
        <SubmitView
          form={form}
          setForm={setForm}
          categories={categories}
          onCancel={() => setView(selectedCategory ? "category" : "home")}
          onSubmit={handleSubmitRecord}
          onPhotoChange={handlePhotoChange}
          photoProcessing={photoProcessing}
          saving={saving}
          saveError={saveError}
          fileInputRef={fileInputRef}
          onUseLocation={handleUseLocation}
          username={username}
        />
      )}

      {view !== "rules" && (
        <p className="text-center text-xs text-neutral-400 mt-8">
          Records are visible to everyone in the club. ·{" "}
          <button onClick={() => setView("rules")} className="underline hover:text-neutral-600">
            Posting &amp; record rules
          </button>
        </p>
      )}
    </div>
  );
}

function LegendsView({ legends, onBack, onAdd, onDelete, onReact, commentsByLegend, onAddComment, onDeleteComment, onOpenProfile, username, onRemoveLocation, currentUserId, isModerator, onReport, onRequireAuth }) {
  const canManage = (userId) => isModerator || (!!currentUserId && userId === currentUserId);
  return (
    <div>
      <button onClick={onBack} className="flex items-center gap-1 text-sm text-amber-700 mb-4 hover:underline">
        <ArrowLeft size={15} /> All categories
      </button>
      <div className="flex items-center justify-between mb-2">
        <h2 className="text-lg font-bold text-amber-950 flex items-center gap-2">
          <Scroll size={20} /> Legends
        </h2>
        <button
          onClick={onAdd}
          className="flex items-center gap-1 bg-amber-800 hover:bg-amber-900 text-white px-3 py-1.5 rounded-lg text-sm font-medium"
        >
          <Plus size={15} /> Add a legend
        </button>
      </div>
      <p className="text-sm text-neutral-500 mb-4">
        The archive — records set before this site existed. These don't compete for "current holder," they're just here for posterity.
      </p>

      {legends.length === 0 ? (
        <div className="text-center py-16 text-neutral-500 border border-dashed border-amber-300 rounded-xl">
          No legends added yet. If there's an old record from before the site, add it here.
        </div>
      ) : (
        <div className="space-y-3">
          {legends.map((l) => (
            <div key={l.id} className="flex gap-3 items-start border border-amber-200 rounded-xl p-3 bg-white relative">
              {l.photo ? (
                <img src={l.photo} alt={l.title} className="w-20 h-20 object-cover rounded-lg bg-amber-100 flex-shrink-0" />
              ) : (
                <div className="w-20 h-20 rounded-lg bg-amber-100 flex items-center justify-center text-amber-400 flex-shrink-0">
                  <Scroll size={24} />
                </div>
              )}
              <div className="min-w-0 flex-1 pr-12">
                <p className="text-xs text-amber-700 font-medium uppercase tracking-wide truncate">{l.category_label}</p>
                <p className="text-sm font-semibold text-amber-950">{l.title}</p>
                <p className="text-xs text-neutral-500 flex items-center gap-1 mt-0.5">
                  <User size={11} />
                  <button onClick={() => onOpenProfile(l.holder_name)} className="hover:underline hover:text-amber-800">
                    {l.holder_name}
                  </button>
                  {l.era && (
                    <>
                      <span className="mx-1">·</span>
                      <Calendar size={11} /> {l.era}
                    </>
                  )}
                </p>
                <LocationLine
                  entry={{
                    locationLabel: l.location_label,
                    latitude: l.latitude,
                    longitude: l.longitude,
                    hasLocation: l.has_location,
                    locationVisibleFrom: l.location_visible_from,
                  }}
                  size="small"
                  onRemove={() => onRemoveLocation(l.id)}
                />
                <p className="text-sm text-neutral-600 mt-1">{l.description}</p>
                <ReactionBar reactions={l.reactions} onReact={(key) => onReact(l.id, key)} size="small" />
                <CommentsSection
                  recordId={l.id}
                  comments={commentsByLegend[l.id] || []}
                  onAdd={onAddComment}
                  onDelete={onDeleteComment}
                  size="small"
                  username={username}
                  currentUserId={currentUserId}
                  isModerator={isModerator}
                  onReport={onReport}
                  onRequireAuth={onRequireAuth}
                />
              </div>
              <div className="absolute top-2 right-2 flex items-center gap-2">
                {l.user_id !== currentUserId && (
                  <ReportButton
                    targetType="legend"
                    targetId={l.id}
                    onReport={onReport}
                    signedIn={!!currentUserId}
                    onRequireAuth={onRequireAuth}
                    size="small"
                  />
                )}
                {canManage(l.user_id) && (
                  <button
                    onClick={() => onDelete(l.id)}
                    title="Delete this legend"
                    className="text-neutral-500 hover:text-red-600 transition"
                  >
                    <Trash2 size={14} />
                  </button>
                )}
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

function AddLegendView({ onCancel, onSubmit, onDone, onUseLocation }) {
  const [title, setTitle] = useState("");
  const [holderName, setHolderName] = useState("");
  const [categoryLabel, setCategoryLabel] = useState("");
  const [era, setEra] = useState("");
  const [description, setDescription] = useState("");
  const [photo, setPhoto] = useState(null);
  const [photoPreview, setPhotoPreview] = useState(null);
  const [photoProcessing, setPhotoProcessing] = useState(false);
  const [locationLabel, setLocationLabel] = useState("");
  const [latitude, setLatitude] = useState(null);
  const [longitude, setLongitude] = useState(null);
  const [locationFromPhoto, setLocationFromPhoto] = useState(false);
  const [locating, setLocating] = useState(false);
  const [locationError, setLocationError] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const fileInputRef = useRef(null);

  async function handlePhotoChange(e) {
    const file = e.target.files && e.target.files[0];
    if (!file) return;
    setPhotoProcessing(true);
    try {
      const [dataUrl, gps] = await Promise.all([resizeImage(file), extractPhotoGPS(file)]);
      setPhoto(dataUrl);
      setPhotoPreview(dataUrl);
      if (gps && latitude === null) {
        setLatitude(gps.latitude);
        setLongitude(gps.longitude);
        setLocationFromPhoto(true);
      }
    } catch {
      setError("Couldn't process that image, try a different photo.");
    } finally {
      setPhotoProcessing(false);
    }
  }

  async function handleSubmit(e) {
    e.preventDefault();
    if (!title.trim() || !holderName.trim() || !categoryLabel.trim() || !description.trim()) {
      setError("Fill in the title, name, category, and description — photo and era are optional since it's an old record.");
      return;
    }
    setSaving(true);
    setError("");
    const result = await onSubmit({
      title: title.trim(),
      holder_name: holderName.trim(),
      category_label: categoryLabel.trim(),
      era: era.trim() || null,
      description: description.trim(),
      photo: photo || null,
      location_label: locationLabel.trim() || null,
      latitude,
      longitude,
    });
    setSaving(false);
    if (result.ok) {
      onDone();
    } else {
      setError(result.message || "Something went wrong. Try again.");
    }
  }

  return (
    <form onSubmit={handleSubmit} className="max-w-lg">
      <button type="button" onClick={onCancel} className="flex items-center gap-1 text-sm text-amber-700 mb-4 hover:underline">
        <ArrowLeft size={15} /> Cancel
      </button>
      <h2 className="text-lg font-bold text-amber-950 mb-1">Add a legend</h2>
      <p className="text-sm text-neutral-500 mb-4">
        For records from before the site existed. A photo isn't required if one doesn't survive.
      </p>

      <div className="space-y-4">
        <div>
          <label className="block text-sm font-medium text-neutral-700 mb-1">Category / what it was for</label>
          <input
            type="text"
            value={categoryLabel}
            onChange={(e) => setCategoryLabel(e.target.value)}
            placeholder='e.g. "Strongest Pint Drunk"'
            className="w-full border border-amber-200 rounded-lg px-3 py-2 text-sm"
          />
        </div>

        <div>
          <label className="block text-sm font-medium text-neutral-700 mb-1">Record title</label>
          <input
            type="text"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            className="w-full border border-amber-200 rounded-lg px-3 py-2 text-sm"
          />
        </div>

        <div>
          <label className="block text-sm font-medium text-neutral-700 mb-1">Who held it</label>
          <input
            type="text"
            value={holderName}
            onChange={(e) => setHolderName(e.target.value)}
            className="w-full border border-amber-200 rounded-lg px-3 py-2 text-sm"
          />
        </div>

        <div>
          <label className="block text-sm font-medium text-neutral-700 mb-1">When (roughly) — optional</label>
          <input
            type="text"
            value={era}
            onChange={(e) => setEra(e.target.value)}
            placeholder='e.g. "circa 2018" or "Christmas 2015"'
            className="w-full border border-amber-200 rounded-lg px-3 py-2 text-sm"
          />
        </div>

        <div>
          <label className="block text-sm font-medium text-neutral-700 mb-1">
            Location <span className="text-neutral-400 font-normal">(optional)</span>
          </label>
          <input
            type="text"
            value={locationLabel}
            onChange={(e) => setLocationLabel(e.target.value)}
            placeholder='e.g. "Newcastle" or "Ben Nevis summit"'
            className="w-full border border-amber-200 rounded-lg px-3 py-2 text-sm"
          />
          <p className="text-xs text-amber-700 bg-amber-50 border border-amber-200 rounded-lg px-2.5 py-2 mt-1">
            Privacy: if your photo has GPS data, or you use your current location, the exact coordinates are saved. They stay
            hidden for {LOCATION_DELAY_DAYS} days, then show publicly as a map pin. Don't share a location at or near your
            home. Any signed-in member can remove a location later.
          </p>
          {latitude ? (
            <div className="flex items-center gap-3 mt-2">
              <p className="text-xs text-green-700 flex items-center gap-1">
                <MapPin size={13} />
                {locationFromPhoto ? `Exact location found in the photo - hidden for ${LOCATION_DELAY_DAYS} days, then public` : `Current location captured - hidden for ${LOCATION_DELAY_DAYS} days, then public`}
              </p>
              <button
                type="button"
                onClick={() => {
                  setLatitude(null);
                  setLongitude(null);
                  setLocationFromPhoto(false);
                }}
                className="text-xs text-red-600 underline whitespace-nowrap"
              >
                Remove location
              </button>
            </div>
          ) : (
            <button
              type="button"
              onClick={() => {
                setLocating(true);
                setLocationError("");
                onUseLocation(
                  (lat, lng) => {
                    setLatitude(lat);
                    setLongitude(lng);
                    setLocationFromPhoto(false);
                    setLocating(false);
                  },
                  (message) => {
                    setLocationError(message);
                    setLocating(false);
                  }
                );
              }}
              disabled={locating}
              className="flex items-center gap-1.5 mt-2 text-xs border border-amber-300 text-amber-800 hover:bg-amber-50 disabled:opacity-60 px-2.5 py-1.5 rounded-lg font-medium"
            >
              {locating ? <Loader2 size={13} className="animate-spin" /> : <MapPin size={13} />}
              {locating ? "Getting location..." : "Use my current location"}
            </button>
          )}
          {locationError && <p className="text-xs text-red-600 mt-1">{locationError}</p>}
        </div>

        <div>
          <label className="block text-sm font-medium text-neutral-700 mb-1">Description</label>
          <textarea
            rows={3}
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            className="w-full border border-amber-200 rounded-lg px-3 py-2 text-sm"
          />
        </div>

        <div>
          <label className="block text-sm font-medium text-neutral-700 mb-1">Photo (optional)</label>
          <input ref={fileInputRef} type="file" accept="image/*" onChange={handlePhotoChange} className="hidden" />
          <button
            type="button"
            onClick={() => fileInputRef.current && fileInputRef.current.click()}
            className="flex items-center gap-2 border border-amber-300 text-amber-800 hover:bg-amber-50 px-3 py-2 rounded-lg text-sm font-medium"
          >
            <Camera size={16} /> {isMobileDevice() ? "Open camera" : "Choose photo"}
          </button>
          {photoProcessing && (
            <p className="text-xs text-neutral-400 mt-1 flex items-center gap-1">
              <Loader2 size={12} className="animate-spin" /> Processing photo...
            </p>
          )}
          {photoPreview && (
            <div className="relative mt-2 inline-block">
              <img src={photoPreview} alt="Preview" className="w-32 h-32 object-cover rounded-lg border border-amber-200" />
              <button
                type="button"
                onClick={() => {
                  setPhoto(null);
                  setPhotoPreview(null);
                  if (locationFromPhoto) {
                    setLatitude(null);
                    setLongitude(null);
                    setLocationFromPhoto(false);
                  }
                  if (fileInputRef.current) fileInputRef.current.value = "";
                }}
                className="absolute -top-2 -right-2 bg-white border border-amber-300 rounded-full p-0.5"
              >
                <X size={14} />
              </button>
            </div>
          )}
        </div>

        {error && <div className="text-sm bg-red-50 text-red-700 border border-red-200 rounded-lg px-3 py-2">{error}</div>}

        <button
          type="submit"
          disabled={saving || photoProcessing}
          className="w-full bg-amber-800 hover:bg-amber-900 disabled:opacity-60 text-white px-4 py-2.5 rounded-lg text-sm font-semibold flex items-center justify-center gap-2"
        >
          {saving ? <Loader2 size={16} className="animate-spin" /> : <Scroll size={16} />}
          {saving ? "Saving..." : "Add to the archive"}
        </button>
      </div>
    </form>
  );
}

function ProfileView({ name, records, legends, onBack, onOpenCategory }) {
  const currentRecords = [];
  const pastRecords = [];
  let totalReactions = 0;

  Object.entries(records).forEach(([category, entries]) => {
    entries.forEach((entry, i) => {
      if (entry.holderName !== name) return;
      const reactionTotal = Object.values(entry.reactions || {}).reduce((sum, n) => sum + n, 0);
      totalReactions += reactionTotal;
      (i === 0 ? currentRecords : pastRecords).push({ category, entry });
    });
  });

  const legendEntries = legends.filter((l) => l.holder_name === name);
  legendEntries.forEach((l) => {
    totalReactions += Object.values(l.reactions || {}).reduce((sum, n) => sum + n, 0);
  });

  const points = [];
  [...currentRecords, ...pastRecords].forEach(({ category, entry }) => {
    if (entry.latitude && entry.longitude) {
      points.push({
        id: entry.id,
        latitude: entry.latitude,
        longitude: entry.longitude,
        title: entry.title,
        category,
        photo: entry.photo,
        kind: "record",
      });
    }
  });
  legendEntries.forEach((l) => {
    if (l.latitude && l.longitude) {
      points.push({
        id: l.id,
        latitude: l.latitude,
        longitude: l.longitude,
        title: l.title,
        category: l.category_label,
        photo: l.photo,
        kind: "legend",
      });
    }
  });

  return (
    <div>
      <button onClick={onBack} className="flex items-center gap-1 text-sm text-amber-700 mb-4 hover:underline">
        <ArrowLeft size={15} /> Back
      </button>

      <div className="flex items-center gap-3 mb-2">
        <div className="bg-amber-800 text-amber-50 rounded-full w-12 h-12 flex items-center justify-center flex-shrink-0">
          <User size={22} />
        </div>
        <div>
          <h2 className="text-lg font-bold text-amber-950">{name}</h2>
          <p className="text-xs text-neutral-500">
            {currentRecords.length} current record{currentRecords.length !== 1 ? "s" : ""} · {pastRecords.length} past ·{" "}
            {totalReactions} reaction{totalReactions !== 1 ? "s" : ""} received
          </p>
        </div>
      </div>

      {points.length > 0 && (
        <div className="mt-4 rounded-xl overflow-hidden border border-amber-200" style={{ height: "40vh", minHeight: 240 }}>
          <MapContainer center={[54.5, -3]} zoom={5} style={{ height: "100%", width: "100%" }}>
            <TileLayer
              attribution='&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors'
              url="https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png"
            />
            <FitBoundsToMarkers points={points} />
            {points.map((p) => (
              <Marker key={`${p.kind}-${p.id}`} position={[p.latitude, p.longitude]}>
                <Popup>
                  <div className="text-sm">
                    {p.photo && (
                      <img src={p.photo} alt={p.title} className="w-full h-24 object-cover rounded mb-1.5" />
                    )}
                    <p className="text-xs font-medium text-amber-700 uppercase tracking-wide">
                      {p.category} {p.kind === "legend" && "· Legend"}
                    </p>
                    <p className="font-semibold text-amber-950">{p.title}</p>
                    {p.kind === "record" && (
                      <button onClick={() => onOpenCategory(p.category)} className="text-amber-700 underline text-xs mt-1">
                        View record
                      </button>
                    )}
                  </div>
                </Popup>
              </Marker>
            ))}
          </MapContainer>
        </div>
      )}

      {currentRecords.length === 0 && pastRecords.length === 0 && legendEntries.length === 0 ? (
        <p className="text-sm text-neutral-400 italic mt-6">No records found under this name yet.</p>
      ) : (
        <>
          {currentRecords.length > 0 && (
            <div className="mt-5">
              <h3 className="text-sm font-semibold text-amber-900 mb-2">Current records held</h3>
              <div className="space-y-2">
                {currentRecords.map(({ category, entry }) => (
                  <button
                    key={entry.id}
                    onClick={() => onOpenCategory(category)}
                    className="w-full flex gap-3 items-start text-left border border-amber-200 rounded-lg p-2 bg-white hover:border-amber-400 transition"
                  >
                    <img src={entry.photo} alt={entry.title} className="w-14 h-14 object-cover rounded-md bg-amber-100 flex-shrink-0" />
                    <div className="min-w-0">
                      <p className="text-xs text-amber-700 font-medium uppercase tracking-wide truncate">{category}</p>
                      <p className="text-sm font-semibold text-amber-950 truncate">{entry.title}</p>
                    </div>
                  </button>
                ))}
              </div>
            </div>
          )}

          {pastRecords.length > 0 && (
            <div className="mt-5">
              <h3 className="text-sm font-semibold text-amber-900 mb-2">Past records held</h3>
              <div className="space-y-2">
                {pastRecords.map(({ category, entry }) => (
                  <button
                    key={entry.id}
                    onClick={() => onOpenCategory(category)}
                    className="w-full flex gap-3 items-start text-left border border-amber-100 rounded-lg p-2 bg-amber-50/40 hover:border-amber-300 transition"
                  >
                    <img src={entry.photo} alt={entry.title} className="w-14 h-14 object-cover rounded-md bg-amber-100 flex-shrink-0" />
                    <div className="min-w-0">
                      <p className="text-xs text-amber-700 font-medium uppercase tracking-wide truncate">{category}</p>
                      <p className="text-sm font-semibold text-amber-950 truncate">{entry.title}</p>
                    </div>
                  </button>
                ))}
              </div>
            </div>
          )}

          {legendEntries.length > 0 && (
            <div className="mt-5">
              <h3 className="text-sm font-semibold text-amber-900 mb-2 flex items-center gap-1.5">
                <Scroll size={15} /> Legends
              </h3>
              <div className="space-y-2">
                {legendEntries.map((l) => (
                  <div key={l.id} className="flex gap-3 items-start border border-amber-100 rounded-lg p-2 bg-amber-50/40">
                    {l.photo ? (
                      <img src={l.photo} alt={l.title} className="w-14 h-14 object-cover rounded-md bg-amber-100 flex-shrink-0" />
                    ) : (
                      <div className="w-14 h-14 rounded-md bg-amber-100 flex items-center justify-center text-amber-400 flex-shrink-0">
                        <Scroll size={18} />
                      </div>
                    )}
                    <div className="min-w-0">
                      <p className="text-xs text-amber-700 font-medium uppercase tracking-wide truncate">{l.category_label}</p>
                      <p className="text-sm font-semibold text-amber-950 truncate">{l.title}</p>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}
        </>
      )}
    </div>
  );
}

function FitBoundsToMarkers({ points }) {
  const map = useMap();
  useEffect(() => {
    if (points.length === 0) return;
    if (points.length === 1) {
      map.setView([points[0].latitude, points[0].longitude], 10);
      return;
    }
    const bounds = L.latLngBounds(points.map((p) => [p.latitude, p.longitude]));
    map.fitBounds(bounds, { padding: [30, 30] });
  }, [points, map]);
  return null;
}

function MapView({ records, legends, onOpenCategory }) {
  const points = [];

  Object.entries(records).forEach(([category, entries]) => {
    entries.forEach((entry, i) => {
      if (entry.latitude && entry.longitude) {
        points.push({
          id: entry.id,
          latitude: entry.latitude,
          longitude: entry.longitude,
          title: entry.title,
          holderName: entry.holderName,
          photo: entry.photo,
          category,
          isCurrent: i === 0,
          kind: "record",
        });
      }
    });
  });

  legends.forEach((l) => {
    if (l.latitude && l.longitude) {
      points.push({
        id: l.id,
        latitude: l.latitude,
        longitude: l.longitude,
        title: l.title,
        holderName: l.holder_name,
        photo: l.photo,
        category: l.category_label,
        kind: "legend",
      });
    }
  });

  return (
    <div>
      <h2 className="text-lg font-bold text-amber-950 mb-1 flex items-center gap-2">
        <MapPin size={20} /> Map
      </h2>
      <p className="text-sm text-neutral-500 mb-4">
        {points.length === 0
          ? "No records have a location yet — add one when you submit a record and it'll show up here."
          : `${points.length} record${points.length !== 1 ? "s" : ""} with a location.`}
      </p>

      {points.length > 0 && (
        <div className="rounded-xl overflow-hidden border border-amber-200" style={{ height: "60vh", minHeight: 320 }}>
          <MapContainer center={[54.5, -3]} zoom={5} style={{ height: "100%", width: "100%" }}>
            <TileLayer
              attribution='&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors'
              url="https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png"
            />
            <FitBoundsToMarkers points={points} />
            {points.map((p) => (
              <Marker key={`${p.kind}-${p.id}`} position={[p.latitude, p.longitude]}>
                <Popup>
                  <div className="text-sm">
                    {p.photo && (
                      <img src={p.photo} alt={p.title} className="w-full h-24 object-cover rounded mb-1.5" />
                    )}
                    <p className="text-xs font-medium text-amber-700 uppercase tracking-wide">
                      {p.category} {p.kind === "legend" && "· Legend"}
                      {p.kind === "record" && !p.isCurrent && " · Past holder"}
                    </p>
                    <p className="font-semibold text-amber-950">{p.title}</p>
                    <p className="text-xs text-neutral-500">{p.holderName}</p>
                    {p.kind === "record" && (
                      <button
                        onClick={() => onOpenCategory(p.category)}
                        className="text-amber-700 underline text-xs mt-1"
                      >
                        View record
                      </button>
                    )}
                  </div>
                </Popup>
              </Marker>
            ))}
          </MapContainer>
        </div>
      )}
    </div>
  );
}

function LeaderboardView({ records, onBack, onOpenProfile }) {
  const allEntries = Object.values(records).flat();

  const currentHolders = Object.values(records)
    .map((entries) => entries[0])
    .filter(Boolean);

  const recordCounts = {};
  currentHolders.forEach((e) => {
    recordCounts[e.holderName] = (recordCounts[e.holderName] || 0) + 1;
  });

  const reactionCounts = {};
  allEntries.forEach((e) => {
    const total = Object.values(e.reactions || {}).reduce((sum, n) => sum + n, 0);
    reactionCounts[e.holderName] = (reactionCounts[e.holderName] || 0) + total;
  });

  const topRecordHolders = Object.entries(recordCounts)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 10);

  const topReactionEarners = Object.entries(reactionCounts)
    .filter(([, count]) => count > 0)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 10);

  const medals = ["🥇", "🥈", "🥉"];

  return (
    <div>
      <button onClick={onBack} className="flex items-center gap-1 text-sm text-amber-700 mb-4 hover:underline">
        <ArrowLeft size={15} /> All categories
      </button>
      <h2 className="text-lg font-bold text-amber-950 mb-4 flex items-center gap-2">
        <Medal size={20} /> Leaderboard
      </h2>

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-6">
        <div>
          <h3 className="text-sm font-semibold text-amber-900 mb-2">Most records currently held</h3>
          {topRecordHolders.length === 0 ? (
            <p className="text-sm text-neutral-400 italic">No records yet.</p>
          ) : (
            <ol className="space-y-1.5">
              {topRecordHolders.map(([name, count], i) => (
                <li
                  key={name}
                  className="flex items-center justify-between text-sm border border-amber-100 rounded-lg px-3 py-2 bg-white"
                >
                  <span className="flex items-center gap-2">
                    <span className="w-6 text-center">{medals[i] || i + 1}</span>
                    <button onClick={() => onOpenProfile(name)} className="font-medium text-amber-950 hover:underline">
                      {name}
                    </button>
                  </span>
                  <span className="text-neutral-500">{count}</span>
                </li>
              ))}
            </ol>
          )}
        </div>

        <div>
          <h3 className="text-sm font-semibold text-amber-900 mb-2">Most reactions received</h3>
          {topReactionEarners.length === 0 ? (
            <p className="text-sm text-neutral-400 italic">No reactions yet.</p>
          ) : (
            <ol className="space-y-1.5">
              {topReactionEarners.map(([name, count], i) => (
                <li
                  key={name}
                  className="flex items-center justify-between text-sm border border-amber-100 rounded-lg px-3 py-2 bg-white"
                >
                  <span className="flex items-center gap-2">
                    <span className="w-6 text-center">{medals[i] || i + 1}</span>
                    <button onClick={() => onOpenProfile(name)} className="font-medium text-amber-950 hover:underline">
                      {name}
                    </button>
                  </span>
                  <span className="text-neutral-500">{count}</span>
                </li>
              ))}
            </ol>
          )}
        </div>
      </div>

      <p className="text-xs text-neutral-400 mt-4">
        Rankings are based on the name typed into "your name" when submitting — spell it consistently to get proper credit!
      </p>
    </div>
  );
}

function SignInPrompt({ message, onSignIn }) {
  return (
    <div className="max-w-md mx-auto text-center py-12">
      <User className="mx-auto text-amber-700 mb-2" size={28} />
      <p className="text-neutral-700 mb-4">{message}</p>
      <button
        onClick={onSignIn}
        className="bg-amber-800 hover:bg-amber-900 text-white px-5 py-2.5 rounded-lg text-sm font-semibold"
      >
        Sign in or create an account
      </button>
    </div>
  );
}

const inputClass = "w-full border border-amber-200 rounded-lg px-3 py-2 text-sm";
const primaryButtonClass =
  "w-full bg-amber-800 hover:bg-amber-900 disabled:opacity-60 text-white px-4 py-2.5 rounded-lg text-sm font-semibold flex items-center justify-center gap-2";

function AuthView({ notice, onCancel }) {
  const [mode, setMode] = useState("signin"); // signin | signup | forgot
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [name, setName] = useState("");
  const [adult, setAdult] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");

  function switchMode(next) {
    setMode(next);
    setError("");
    setMessage("");
  }

  async function handleSignIn(e) {
    e.preventDefault();
    setBusy(true);
    setError("");
    const { error: err } = await supabase.auth.signInWithPassword({ email: email.trim(), password });
    setBusy(false);
    if (err) {
      setError(
        /confirm/i.test(err.message)
          ? "Please confirm your email first. Check your inbox for the link."
          : "That email and password don't match."
      );
    }
    // On success the app notices the new session and moves on by itself.
  }

  async function handleSignUp(e) {
    e.preventDefault();
    const username = name.trim();
    if (username.length < 2 || username.length > 30) {
      setError("Pick a username between 2 and 30 characters.");
      return;
    }
    if (password.length < 8) {
      setError("Use a password of at least 8 characters.");
      return;
    }
    if (!adult) {
      setError("You need to be 18 or over to join.");
      return;
    }
    setBusy(true);
    setError("");
    const { data: free, error: freeErr } = await supabase.rpc("username_available", { p_name: username });
    if (freeErr) {
      setBusy(false);
      setError("Couldn't check that username. Try again.");
      return;
    }
    if (!free) {
      setBusy(false);
      setError(`"${username}" is already taken. Try another.`);
      return;
    }
    const { data, error: err } = await supabase.auth.signUp({
      email: email.trim(),
      password,
      options: { data: { username }, emailRedirectTo: window.location.origin },
    });
    setBusy(false);
    if (err) {
      const m = err.message || "";
      if (/rate limit/i.test(m)) setError("Lots of people are signing up right now. Please try again in a little while.");
      else if (/already registered/i.test(m)) setError("That email already has an account. Try signing in.");
      else if (/database error/i.test(m)) setError("That username isn't available. Try another one.");
      else if (/password/i.test(m)) setError("That password isn't strong enough. Try a longer one.");
      else setError("Couldn't create the account. Check your details and try again.");
      return;
    }
    if (!data.session) {
      setMessage("Almost there! We've emailed you a link. Click it to finish creating your account.");
    }
    // If a session came back, the app signs you straight in.
  }

  async function handleForgot(e) {
    e.preventDefault();
    setBusy(true);
    setError("");
    const { error: err } = await supabase.auth.resetPasswordForEmail(email.trim(), {
      redirectTo: window.location.origin,
    });
    setBusy(false);
    if (err) setError("Couldn't send that right now. Try again in a little while.");
    else setMessage("If that email has an account, a link to reset the password is on its way.");
  }

  return (
    <div className="max-w-md mx-auto">
      <div className="flex items-center gap-2 mb-2">
        <User className="text-amber-800" size={22} />
        <h2 className="text-lg font-bold text-amber-950">
          {mode === "signup" ? "Create your account" : mode === "forgot" ? "Reset your password" : "Sign in"}
        </h2>
      </div>
      {notice && mode !== "forgot" && (
        <p className="text-sm text-amber-800 bg-amber-50 border border-amber-200 rounded-lg px-3 py-2 mb-3">{notice}</p>
      )}

      {message ? (
        <div className="text-sm bg-green-50 text-green-800 border border-green-200 rounded-lg px-3 py-3 mb-3">{message}</div>
      ) : mode === "signin" ? (
        <form onSubmit={handleSignIn} className="space-y-3">
          <input type="email" required placeholder="Email" value={email} onChange={(e) => setEmail(e.target.value)} className={inputClass} autoFocus />
          <input type="password" required placeholder="Password" value={password} onChange={(e) => setPassword(e.target.value)} className={inputClass} />
          {error && <div className="text-sm bg-red-50 text-red-700 border border-red-200 rounded-lg px-3 py-2">{error}</div>}
          <button type="submit" disabled={busy} className={primaryButtonClass}>
            {busy ? <Loader2 size={16} className="animate-spin" /> : <LogIn size={16} />}
            {busy ? "Signing in..." : "Sign in"}
          </button>
          <button type="button" onClick={() => switchMode("forgot")} className="w-full text-sm text-neutral-500 hover:underline">
            Forgot your password?
          </button>
        </form>
      ) : mode === "signup" ? (
        <form onSubmit={handleSignUp} className="space-y-3">
          <div>
            <input type="text" required placeholder="Username (this is what others see)" value={name} onChange={(e) => setName(e.target.value)} className={inputClass} autoFocus maxLength={30} />
            <p className="text-xs text-neutral-400 mt-1">Your username can't be changed later, so pick one you'll be happy with.</p>
          </div>
          <input type="email" required placeholder="Email (kept private)" value={email} onChange={(e) => setEmail(e.target.value)} className={inputClass} />
          <input type="password" required placeholder="Password (8+ characters)" value={password} onChange={(e) => setPassword(e.target.value)} className={inputClass} />
          <label className="flex items-start gap-2 text-sm text-neutral-700">
            <input type="checkbox" checked={adult} onChange={(e) => setAdult(e.target.checked)} className="mt-1" />
            <span>I'm 18 or over, and I've read the rules.</span>
          </label>
          {error && <div className="text-sm bg-red-50 text-red-700 border border-red-200 rounded-lg px-3 py-2">{error}</div>}
          <button type="submit" disabled={busy} className={primaryButtonClass}>
            {busy ? <Loader2 size={16} className="animate-spin" /> : <Check size={16} />}
            {busy ? "Creating..." : "Create account"}
          </button>
        </form>
      ) : (
        <form onSubmit={handleForgot} className="space-y-3">
          <p className="text-sm text-neutral-500">Enter your email and we'll send you a link to choose a new password.</p>
          <input type="email" required placeholder="Email" value={email} onChange={(e) => setEmail(e.target.value)} className={inputClass} autoFocus />
          {error && <div className="text-sm bg-red-50 text-red-700 border border-red-200 rounded-lg px-3 py-2">{error}</div>}
          <button type="submit" disabled={busy} className={primaryButtonClass}>
            {busy ? <Loader2 size={16} className="animate-spin" /> : <Mail size={16} />}
            {busy ? "Sending..." : "Send reset link"}
          </button>
        </form>
      )}

      <div className="mt-4 space-y-2 text-center text-sm">
        {mode === "signin" && (
          <button onClick={() => switchMode("signup")} className="text-amber-800 hover:underline block w-full">
            New here? Create an account
          </button>
        )}
        {mode !== "signin" && (
          <button onClick={() => switchMode("signin")} className="text-amber-800 hover:underline block w-full">
            Back to sign in
          </button>
        )}
        <button onClick={onCancel} className="text-neutral-500 hover:underline block w-full">
          Just browsing for now
        </button>
      </div>
    </div>
  );
}

function ResetPasswordView({ onDone }) {
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [done, setDone] = useState(false);

  async function handleSubmit(e) {
    e.preventDefault();
    if (password.length < 8) {
      setError("Use a password of at least 8 characters.");
      return;
    }
    setBusy(true);
    setError("");
    const { error: err } = await supabase.auth.updateUser({ password });
    setBusy(false);
    if (err) setError("Couldn't change the password. The link may have expired, so request a new one.");
    else setDone(true);
  }

  return (
    <div className="max-w-md mx-auto">
      <h2 className="text-lg font-bold text-amber-950 mb-3">Choose a new password</h2>
      {done ? (
        <div className="space-y-3">
          <div className="text-sm bg-green-50 text-green-800 border border-green-200 rounded-lg px-3 py-3">
            Password changed. You're signed in.
          </div>
          <button onClick={onDone} className={primaryButtonClass}>
            Go to the site
          </button>
        </div>
      ) : (
        <form onSubmit={handleSubmit} className="space-y-3">
          <input type="password" required placeholder="New password (8+ characters)" value={password} onChange={(e) => setPassword(e.target.value)} className={inputClass} autoFocus />
          {error && <div className="text-sm bg-red-50 text-red-700 border border-red-200 rounded-lg px-3 py-2">{error}</div>}
          <button type="submit" disabled={busy} className={primaryButtonClass}>
            {busy ? <Loader2 size={16} className="animate-spin" /> : <Check size={16} />}
            {busy ? "Saving..." : "Save new password"}
          </button>
        </form>
      )}
    </div>
  );
}

function ModerationView({ reports, records, legends, commentsByRecord, commentsByLegend, onDeleteTarget, onDismiss }) {
  function findTarget(r) {
    if (r.target_type === "record") {
      for (const [category, entries] of Object.entries(records)) {
        const e = entries.find((x) => x.id === r.target_id);
        if (e) return { title: e.title, by: e.holderName, photo: e.photo, text: e.description, where: category };
      }
    } else if (r.target_type === "legend") {
      const l = legends.find((x) => x.id === r.target_id);
      if (l) return { title: l.title, by: l.holder_name, photo: l.photo, text: l.description, where: "Legends" };
    } else {
      const all = [...Object.values(commentsByRecord).flat(), ...Object.values(commentsByLegend).flat()];
      const c = all.find((x) => x.id === r.target_id);
      if (c) return { title: "Comment", by: c.commenter_name, text: c.comment_text, where: "" };
    }
    return null;
  }

  return (
    <div>
      <h2 className="text-lg font-bold text-amber-950 mb-1 flex items-center gap-2">
        <ShieldCheck size={20} /> Moderation
      </h2>
      <p className="text-sm text-neutral-500 mb-4">
        Posts members have reported. Delete one that breaks the rules, or dismiss the report if it's fine.
      </p>

      {reports.length === 0 ? (
        <div className="text-center py-16 text-neutral-500 border border-dashed border-amber-300 rounded-xl">
          No open reports. All quiet.
        </div>
      ) : (
        <div className="space-y-3">
          {reports.map((r) => {
            const t = findTarget(r);
            return (
              <div key={r.id} className="border border-amber-200 rounded-xl p-3 bg-white">
                <p className="text-xs text-red-700 font-medium">
                  {r.reason} <span className="text-neutral-400 font-normal">· {r.target_type} · {formatDate(r.created_at)}</span>
                </p>
                {r.details && <p className="text-xs text-neutral-600 mt-1">"{r.details}"</p>}
                {t ? (
                  <div className="flex gap-3 items-start mt-2 bg-amber-50/50 border border-amber-100 rounded-lg p-2">
                    {t.photo && <img src={t.photo} alt="" className="w-14 h-14 object-cover rounded-md bg-amber-100 flex-shrink-0" />}
                    <div className="min-w-0">
                      <p className="text-xs text-amber-700 uppercase tracking-wide truncate">{t.where}</p>
                      <p className="text-sm font-semibold text-amber-950">{t.title}</p>
                      <p className="text-xs text-neutral-500">by {t.by}</p>
                      <p className="text-xs text-neutral-600 mt-1">{t.text}</p>
                    </div>
                  </div>
                ) : (
                  <p className="text-xs text-neutral-400 italic mt-2">This post has already been removed.</p>
                )}
                <div className="flex gap-3 mt-3">
                  {t && (
                    <button
                      onClick={() => onDeleteTarget(r)}
                      className="text-xs bg-red-600 hover:bg-red-700 text-white px-3 py-1.5 rounded-lg font-medium"
                    >
                      Delete post
                    </button>
                  )}
                  <button
                    onClick={() => onDismiss(r)}
                    className="text-xs border border-amber-300 text-amber-800 hover:bg-amber-50 px-3 py-1.5 rounded-lg font-medium"
                  >
                    {t ? "Dismiss report" : "Clear"}
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

function RulesView({ onContinue }) {
  return (
    <div className="max-w-lg mx-auto">
      <div className="flex items-center gap-2 mb-4">
        <Trophy className="text-amber-800" size={22} />
        <h2 className="text-lg font-bold text-amber-950">Welcome to the club</h2>
      </div>

      <div className="mb-5">
        <h3 className="text-sm font-semibold text-amber-900 mb-2">Posting rules</h3>
        <ul className="space-y-1.5 text-sm text-neutral-700">
          {POSTING_RULES.map((rule, i) => (
            <li key={i} className="flex gap-2">
              <span className="text-amber-400">•</span>
              <span>{rule}</span>
            </li>
          ))}
        </ul>
      </div>

      <div className="mb-6">
        <h3 className="text-sm font-semibold text-amber-900 mb-2">Record rules</h3>
        <ul className="space-y-1.5 text-sm text-neutral-700">
          {RECORD_RULES.map((rule, i) => (
            <li key={i} className="flex gap-2">
              <span className="text-amber-400">•</span>
              <span>{rule}</span>
            </li>
          ))}
        </ul>
      </div>

      <button
        onClick={onContinue}
        className="w-full bg-amber-800 hover:bg-amber-900 text-white px-4 py-2.5 rounded-lg text-sm font-semibold"
      >
        Got it, take me to the records
      </button>
    </div>
  );
}

function SubscribeView({ onCancel }) {
  const [email, setEmail] = useState("");
  const [frequency, setFrequency] = useState("daily");
  const [status, setStatus] = useState("idle"); // idle | saving | done | error

  async function handleSubmit(e) {
    e.preventDefault();
    if (!email.trim()) return;
    setStatus("saving");
    const { error } = await supabase.rpc("subscribe", { p_email: email.trim(), p_frequency: frequency });
    setStatus(error ? "error" : "done");
  }

  return (
    <div className="max-w-md">
      <button onClick={onCancel} className="flex items-center gap-1 text-sm text-amber-700 mb-4 hover:underline">
        <ArrowLeft size={15} /> Back
      </button>
      <h2 className="text-lg font-bold text-amber-950 mb-1">Get email updates</h2>
      <p className="text-sm text-neutral-500 mb-4">Hear about new records as they're set.</p>

      {status === "done" ? (
        <div className="border border-green-200 bg-green-50 rounded-lg p-4 text-sm text-green-800 flex items-start gap-2">
          <CheckCircle2 size={18} className="flex-shrink-0 mt-0.5" />
          <span>
            You're subscribed{" "}
            {frequency === "instant" ? "to instant emails for every new record." : "to a daily digest of new records."}{" "}
            Every email includes an unsubscribe link.
          </span>
        </div>
      ) : (
        <form onSubmit={handleSubmit} className="space-y-4">
          <div>
            <label className="block text-sm font-medium text-neutral-700 mb-1">Email address</label>
            <input
              type="email"
              required
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="you@example.com"
              className="w-full border border-amber-200 rounded-lg px-3 py-2 text-sm"
            />
          </div>

          <div>
            <label className="block text-sm font-medium text-neutral-700 mb-2">How often?</label>
            <div className="space-y-2">
              <label className="flex items-center gap-2 text-sm border border-amber-200 rounded-lg px-3 py-2 cursor-pointer">
                <input
                  type="radio"
                  name="frequency"
                  value="instant"
                  checked={frequency === "instant"}
                  onChange={() => setFrequency("instant")}
                />
                Instantly — one email per new record
              </label>
              <label className="flex items-center gap-2 text-sm border border-amber-200 rounded-lg px-3 py-2 cursor-pointer">
                <input
                  type="radio"
                  name="frequency"
                  value="daily"
                  checked={frequency === "daily"}
                  onChange={() => setFrequency("daily")}
                />
                Daily digest — one summary email per day
              </label>
            </div>
          </div>

          {status === "error" && (
            <div className="text-sm bg-red-50 text-red-700 border border-red-200 rounded-lg px-3 py-2">
              Something went wrong saving that. Try again.
            </div>
          )}

          <button
            type="submit"
            disabled={status === "saving"}
            className="w-full bg-amber-800 hover:bg-amber-900 disabled:opacity-60 text-white px-4 py-2.5 rounded-lg text-sm font-semibold flex items-center justify-center gap-2"
          >
            {status === "saving" ? <Loader2 size={16} className="animate-spin" /> : <Mail size={16} />}
            {status === "saving" ? "Saving..." : "Subscribe"}
          </button>
        </form>
      )}
    </div>
  );
}

function RecordThumb({ photo, alt }) {
  if (!photo) {
    return (
      <div className="w-full h-40 bg-amber-100 rounded-lg flex items-center justify-center text-amber-400">
        <ImageOff size={28} />
      </div>
    );
  }
  return <img src={photo} alt={alt} className="w-full h-40 object-cover rounded-lg bg-amber-100" />;
}

function HomeView({ categories, records, onSelect, searchQuery, setSearchQuery }) {
  const query = searchQuery.trim().toLowerCase();

  const searchResults = query
    ? Object.values(records)
        .flat()
        .filter((e) =>
          [e.title, e.holderName, e.description, e.category, e.locationLabel].some((field) =>
            (field || "").toLowerCase().includes(query)
          )
        )
        .sort((a, b) => new Date(b.date).getTime() - new Date(a.date).getTime())
    : null;

  return (
    <div>
      <div className="relative mb-4">
        <Search size={16} className="absolute left-3 top-1/2 -translate-y-1/2 text-amber-400" />
        <input
          type="text"
          value={searchQuery}
          onChange={(e) => setSearchQuery(e.target.value)}
          placeholder="Search records, holders, categories..."
          className="w-full border border-amber-200 rounded-lg pl-9 pr-8 py-2 text-sm"
        />
        {searchQuery && (
          <button
            onClick={() => setSearchQuery("")}
            className="absolute right-2 top-1/2 -translate-y-1/2 text-neutral-400 hover:text-neutral-600"
          >
            <X size={16} />
          </button>
        )}
      </div>

      {searchResults ? (
        searchResults.length === 0 ? (
          <div className="text-center py-16 text-neutral-500">No records match "{searchQuery}".</div>
        ) : (
          <div className="space-y-2">
            {searchResults.map((e) => (
              <button
                key={e.id}
                onClick={() => onSelect(e.category)}
                className="w-full flex gap-3 items-start text-left border border-amber-200 rounded-lg p-2 bg-white hover:border-amber-400 transition"
              >
                <img src={e.photo} alt={e.title} className="w-16 h-16 object-cover rounded-md bg-amber-100 flex-shrink-0" />
                <div className="min-w-0 flex-1">
                  <p className="text-xs text-amber-700 font-medium uppercase tracking-wide truncate">{e.category}</p>
                  <p className="text-sm font-semibold text-amber-950 truncate">{e.title}</p>
                  <p className="text-xs text-neutral-500 flex items-center gap-1">
                    <User size={11} /> {e.holderName}
                    <span className="mx-1">·</span>
                    <Calendar size={11} /> {formatDate(e.date)}
                  </p>
                </div>
              </button>
            ))}
          </div>
        )
      ) : categories.length === 0 ? (
        <div className="text-center py-16 text-neutral-500">No categories yet. Be the first to set a record.</div>
      ) : (
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          {categories.map((cat) => {
            const entries = records[cat] || [];
            const current = entries[0];
            return (
              <button
                key={cat}
                onClick={() => onSelect(cat)}
                className="text-left border border-amber-200 rounded-xl p-3 hover:border-amber-400 hover:shadow-sm transition bg-white"
              >
                <RecordThumb photo={current && current.photo} alt={cat} />
                <h3 className="mt-2 font-semibold text-amber-950 text-sm">{cat}</h3>
                {current ? (
                  <>
                    <p className="text-xs text-neutral-500 mt-1 flex items-center gap-1">
                      <User size={12} /> {current.holderName}
                    </p>
                    <ReactionBar reactions={current.reactions} readOnly size="small" />
                  </>
                ) : (
                  <p className="text-xs text-neutral-400 mt-1 italic">No record set yet</p>
                )}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}

function ReactionBar({ reactions, onReact, size = "normal", readOnly = false }) {
  const counts = { ...emptyReactions(), ...reactions };
  const active = REACTIONS.filter((r) => !readOnly || counts[r.key] > 0);
  if (readOnly && active.length === 0) return null;

  const btnClass =
    size === "small"
      ? "flex items-center gap-0.5 text-xs px-1.5 py-0.5 rounded-full border border-amber-200 hover:bg-amber-100 transition"
      : "flex items-center gap-1 text-sm px-2 py-1 rounded-full border border-amber-200 hover:bg-amber-100 transition";
  const spanClass =
    size === "small"
      ? "flex items-center gap-0.5 text-xs px-1.5 py-0.5 rounded-full border border-amber-100 bg-amber-50"
      : "flex items-center gap-1 text-sm px-2 py-1 rounded-full border border-amber-100 bg-amber-50";

  return (
    <div className="flex flex-wrap gap-1.5 mt-2">
      {active.map((r) =>
        readOnly ? (
          <span key={r.key} className={spanClass}>
            <span>{r.emoji}</span>
            <span className="text-neutral-500">{counts[r.key]}</span>
          </span>
        ) : (
          <button
            key={r.key}
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onReact(r.key);
            }}
            className={btnClass}
          >
            <span>{r.emoji}</span>
            {counts[r.key] > 0 && <span className="text-neutral-500">{counts[r.key]}</span>}
          </button>
        )
      )}
    </div>
  );
}

function LocationLine({ entry, size = "normal", onRemove }) {
  const hasVisible = !!entry.locationLabel || !!(entry.latitude && entry.longitude);
  const isHidden = !hasVisible && !!entry.hasLocation;
  if (!hasVisible && !isHidden) return null;

  const textClass = size === "small" ? "text-xs" : "text-sm";
  const iconSize = size === "small" ? 11 : 12;
  const mapUrl =
    entry.latitude && entry.longitude ? `https://www.google.com/maps?q=${entry.latitude},${entry.longitude}` : null;

  const removeButton = onRemove && (
    <button
      type="button"
      onClick={(e) => {
        e.stopPropagation();
        onRemove();
      }}
      className="text-red-600 underline ml-2"
    >
      remove location
    </button>
  );

  if (isHidden) {
    const visibleFrom = entry.locationVisibleFrom ? formatDate(entry.locationVisibleFrom) : null;
    return (
      <p className={`text-neutral-400 flex flex-wrap items-center gap-1 mt-0.5 ${textClass}`}>
        <MapPin size={iconSize} />
        Location hidden for now{visibleFrom ? ` — shown from ${visibleFrom}` : ""}
        {removeButton}
      </p>
    );
  }

  return (
    <p className={`text-neutral-500 flex flex-wrap items-center gap-1 mt-0.5 ${textClass}`}>
      <MapPin size={iconSize} />
      {entry.locationLabel || "Location"}
      {mapUrl && (
        <a
          href={mapUrl}
          target="_blank"
          rel="noopener noreferrer"
          className="text-amber-700 underline ml-1"
          onClick={(e) => e.stopPropagation()}
        >
          view on map
        </a>
      )}
      {removeButton}
    </p>
  );
}

const REPORT_REASONS = [
  "Not about drinking",
  "Fake or misleading",
  "Offensive or inappropriate",
  "Shows someone's home or personal details",
  "Spam",
  "Something else",
];

// A small flag that opens a short form. Signed-out visitors are sent to sign in first.
function ReportButton({ targetType, targetId, onReport, signedIn, onRequireAuth, size = "normal" }) {
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState(REPORT_REASONS[0]);
  const [details, setDetails] = useState("");
  const [status, setStatus] = useState("idle"); // idle | sending | ok | duplicate | error

  async function submit(e) {
    e.preventDefault();
    setStatus("sending");
    const result = await onReport(targetType, targetId, reason, details.trim());
    if (result === "auth") {
      setStatus("idle");
      setOpen(false);
      return;
    }
    setStatus(result);
  }

  return (
    <span className="relative inline-block">
      <button
        type="button"
        title="Report this"
        onClick={(e) => {
          e.stopPropagation();
          if (!signedIn) {
            onRequireAuth("Sign in to report a post.");
            return;
          }
          setOpen((o) => !o);
          setStatus("idle");
        }}
        className="text-neutral-500 hover:text-amber-700 transition"
      >
        <Flag size={size === "small" ? 12 : 14} />
      </button>
      {open && (
        <div
          className="absolute right-0 z-20 mt-1 w-64 bg-white border border-amber-200 rounded-lg shadow-lg p-3 text-xs text-left"
          onClick={(e) => e.stopPropagation()}
        >
          {status === "ok" ? (
            <div className="space-y-2">
              <p className="text-neutral-700">Thanks. A moderator will take a look.</p>
              <button type="button" onClick={() => setOpen(false)} className="text-amber-700 underline">
                Close
              </button>
            </div>
          ) : status === "duplicate" ? (
            <div className="space-y-2">
              <p className="text-neutral-700">You've already reported this one.</p>
              <button type="button" onClick={() => setOpen(false)} className="text-amber-700 underline">
                Close
              </button>
            </div>
          ) : (
            <form onSubmit={submit} className="space-y-2">
              <p className="font-medium text-amber-950">Report this post</p>
              <select
                value={reason}
                onChange={(e) => setReason(e.target.value)}
                className="w-full border border-amber-200 rounded-lg px-2 py-1.5 text-xs"
              >
                {REPORT_REASONS.map((r) => (
                  <option key={r} value={r}>
                    {r}
                  </option>
                ))}
              </select>
              <textarea
                rows={2}
                maxLength={500}
                value={details}
                onChange={(e) => setDetails(e.target.value)}
                placeholder="Anything else a moderator should know? (optional)"
                className="w-full border border-amber-200 rounded-lg px-2 py-1.5 text-xs"
              />
              {status === "error" && <p className="text-red-600">Couldn't send that. Try again.</p>}
              <div className="flex gap-3 items-center">
                <button
                  type="submit"
                  disabled={status === "sending"}
                  className="bg-amber-800 hover:bg-amber-900 disabled:opacity-60 text-white px-2.5 py-1 rounded-lg font-medium"
                >
                  {status === "sending" ? "Sending..." : "Send report"}
                </button>
                <button type="button" onClick={() => setOpen(false)} className="text-neutral-500 underline">
                  Cancel
                </button>
              </div>
            </form>
          )}
        </div>
      )}
    </span>
  );
}

function CommentsSection({
  recordId,
  comments,
  onAdd,
  onDelete,
  size = "normal",
  username,
  currentUserId,
  isModerator,
  onReport,
  onRequireAuth,
}) {
  const [open, setOpen] = useState(false);
  const [text, setText] = useState("");
  const [posting, setPosting] = useState(false);
  const textClass = size === "small" ? "text-xs" : "text-sm";

  async function handlePost(e) {
    e.preventDefault();
    if (!username || !text.trim()) return;
    setPosting(true);
    const result = await onAdd(recordId, username, text.trim());
    setPosting(false);
    if (result.ok) setText("");
  }

  return (
    <div className="mt-2">
      <button
        onClick={() => setOpen((o) => !o)}
        className={`flex items-center gap-1 text-neutral-500 hover:text-amber-700 ${textClass}`}
      >
        <MessageCircle size={size === "small" ? 12 : 14} />
        {comments.length > 0 ? `${comments.length} comment${comments.length > 1 ? "s" : ""}` : "Add a comment"}
      </button>

      {open && (
        <div className="mt-2 space-y-2">
          {comments.map((c) => {
            const canDelete = isModerator || (!!currentUserId && c.user_id === currentUserId);
            return (
              <div
                key={c.id}
                className="flex items-start justify-between gap-2 bg-amber-50/60 border border-amber-100 rounded-lg px-2.5 py-1.5"
              >
                <p className={textClass}>
                  <span className="font-medium text-amber-950">{c.commenter_name}</span>{" "}
                  <span className="text-neutral-600">{c.comment_text}</span>
                </p>
                <span className="flex items-center gap-1.5 flex-shrink-0">
                  {c.user_id !== currentUserId && (
                    <ReportButton
                      targetType="comment"
                      targetId={c.id}
                      onReport={onReport}
                      signedIn={!!currentUserId}
                      onRequireAuth={onRequireAuth}
                      size="small"
                    />
                  )}
                  {canDelete && (
                    <button
                      onClick={() => onDelete(recordId, c.id)}
                      title="Delete comment"
                      className="text-neutral-500 hover:text-red-600"
                    >
                      <Trash2 size={12} />
                    </button>
                  )}
                </span>
              </div>
            );
          })}

          {currentUserId ? (
            <form onSubmit={handlePost} className="flex flex-col sm:flex-row gap-1.5">
              <input
                type="text"
                placeholder="Say something..."
                value={text}
                onChange={(e) => setText(e.target.value)}
                maxLength={500}
                className="border border-amber-200 rounded-lg px-2 py-1 text-xs flex-1"
              />
              <button
                type="submit"
                disabled={posting}
                className="bg-amber-800 hover:bg-amber-900 disabled:opacity-60 text-white px-2.5 py-1 rounded-lg text-xs font-medium flex-shrink-0"
              >
                {posting ? "..." : "Post"}
              </button>
            </form>
          ) : (
            <button onClick={() => onRequireAuth("Sign in to comment.")} className="text-xs text-amber-700 underline">
              Sign in to comment
            </button>
          )}
        </div>
      )}
    </div>
  );
}

function CategoryView({
  category,
  entries,
  onBack,
  onNewRecord,
  onReact,
  onDelete,
  onRename,
  commentsByRecord,
  onAddComment,
  onDeleteComment,
  onOpenProfile,
  username,
  onRemoveLocation,
  currentUserId,
  isModerator,
  onReport,
  onRequireAuth,
}) {
  const canManage = (userId) => isModerator || (!!currentUserId && userId === currentUserId);
  const [current, ...past] = entries;
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(category);
  const [renameError, setRenameError] = useState("");
  const [renaming, setRenaming] = useState(false);

  async function saveRename() {
    setRenaming(true);
    setRenameError("");
    const result = await onRename(category, draft);
    setRenaming(false);
    if (result.ok) {
      setEditing(false);
    } else {
      setRenameError(result.message || "Couldn't rename category.");
    }
  }

  return (
    <div>
      <button onClick={onBack} className="flex items-center gap-1 text-sm text-amber-700 mb-4 hover:underline">
        <ArrowLeft size={15} /> All categories
      </button>

      {editing ? (
        <div className="mb-3">
          <div className="flex items-center gap-2">
            <input
              type="text"
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              className="text-lg font-bold text-amber-950 border border-amber-300 rounded-lg px-2 py-1 flex-1"
              autoFocus
            />
            <button
              onClick={saveRename}
              disabled={renaming}
              className="text-green-700 hover:bg-green-50 rounded-lg p-1.5 disabled:opacity-50"
              title="Save"
            >
              {renaming ? <Loader2 size={18} className="animate-spin" /> : <Check size={18} />}
            </button>
            <button
              onClick={() => {
                setEditing(false);
                setDraft(category);
                setRenameError("");
              }}
              className="text-neutral-400 hover:bg-neutral-100 rounded-lg p-1.5"
              title="Cancel"
            >
              <X size={18} />
            </button>
          </div>
          {renameError && <p className="text-xs text-red-600 mt-1">{renameError}</p>}
        </div>
      ) : (
        <h2 className="text-lg font-bold text-amber-950 mb-3 flex items-center gap-2">
          {category}
          {isModerator && (
            <button
              onClick={() => {
                setDraft(category);
                setEditing(true);
              }}
              className="text-neutral-500 hover:text-amber-700 transition"
              title="Rename category"
            >
              <Pencil size={15} />
            </button>
          )}
        </h2>
      )}

      {!current ? (
        <div className="text-center py-12 border border-dashed border-amber-300 rounded-xl text-neutral-500">
          <p className="mb-3">No record holder yet for this category.</p>
          <button onClick={onNewRecord} className="bg-amber-800 hover:bg-amber-900 text-white px-4 py-2 rounded-lg text-sm font-medium">
            Claim this record
          </button>
        </div>
      ) : (
        <div className="border border-amber-200 rounded-xl p-4 bg-white relative">
          <div className="absolute top-3 right-3 flex items-center gap-2">
            {current.userId !== currentUserId && (
              <ReportButton
                targetType="record"
                targetId={current.id}
                onReport={onReport}
                signedIn={!!currentUserId}
                onRequireAuth={onRequireAuth}
              />
            )}
            {canManage(current.userId) && (
              <button
                onClick={() => onDelete(category, current.id)}
                title="Delete this record"
                className="text-neutral-500 hover:text-red-600 transition"
              >
                <Trash2 size={16} />
              </button>
            )}
          </div>
          <div className="flex flex-col sm:flex-row gap-4">
            <img
              src={current.photo}
              alt={current.title}
              className="w-full sm:w-56 h-48 object-cover rounded-lg bg-amber-100 flex-shrink-0"
            />
            <div className="flex-1">
              <p className="text-xs font-medium text-amber-700 uppercase tracking-wide">Current record holder</p>
              <h3 className="text-lg font-bold text-amber-950 mt-1 pr-14">{current.title}</h3>
              <p className="text-sm text-neutral-700 flex items-center gap-1 mt-1">
                <User size={13} />
                <button onClick={() => onOpenProfile(current.holderName)} className="hover:underline hover:text-amber-800">
                  {current.holderName}
                </button>
              </p>
              <p className="text-xs text-neutral-400 flex items-center gap-1 mt-0.5">
                <Calendar size={12} /> {formatDate(current.date)}
              </p>
              <LocationLine entry={current} onRemove={() => onRemoveLocation(category, current.id)} />
              <p className="text-sm text-neutral-600 mt-2 whitespace-pre-wrap">{current.description}</p>
              <ReactionBar reactions={current.reactions} onReact={(key) => onReact(category, current.id, key)} />
              <CommentsSection
                recordId={current.id}
                comments={commentsByRecord[current.id] || []}
                onAdd={onAddComment}
                onDelete={onDeleteComment}
                username={username}
                currentUserId={currentUserId}
                isModerator={isModerator}
                onReport={onReport}
                onRequireAuth={onRequireAuth}
              />
            </div>
          </div>
        </div>
      )}

      {past.length > 0 && (
        <div className="mt-6">
          <h4 className="text-sm font-semibold text-amber-900 mb-2">Past record holders</h4>
          <div className="space-y-2">
            {past.map((e) => (
              <div key={e.id} className="flex gap-3 items-start border border-amber-100 rounded-lg p-2 bg-amber-50/40 relative">
                <img src={e.photo} alt={e.title} className="w-16 h-16 object-cover rounded-md bg-amber-100 flex-shrink-0" />
                <div className="min-w-0 flex-1 pr-12">
                  <p className="text-sm font-medium text-amber-950 truncate">{e.title}</p>
                  <p className="text-xs text-neutral-500 flex items-center gap-1">
                    <User size={11} />
                    <button onClick={() => onOpenProfile(e.holderName)} className="hover:underline hover:text-amber-800">
                      {e.holderName}
                    </button>
                    <span className="mx-1">·</span>
                    <Calendar size={11} /> {formatDate(e.date)}
                  </p>
                  <LocationLine entry={e} size="small" onRemove={() => onRemoveLocation(category, e.id)} />
                  <ReactionBar reactions={e.reactions} onReact={(key) => onReact(category, e.id, key)} size="small" />
                  <CommentsSection
                    recordId={e.id}
                    comments={commentsByRecord[e.id] || []}
                    onAdd={onAddComment}
                    onDelete={onDeleteComment}
                    size="small"
                    username={username}
                    currentUserId={currentUserId}
                    isModerator={isModerator}
                    onReport={onReport}
                    onRequireAuth={onRequireAuth}
                  />
                </div>
                <div className="absolute top-2 right-2 flex items-center gap-2">
                  {e.userId !== currentUserId && (
                    <ReportButton
                      targetType="record"
                      targetId={e.id}
                      onReport={onReport}
                      signedIn={!!currentUserId}
                      onRequireAuth={onRequireAuth}
                      size="small"
                    />
                  )}
                  {canManage(e.userId) && (
                    <button
                      onClick={() => onDelete(category, e.id)}
                      title="Delete this record"
                      className="text-neutral-500 hover:text-red-600 transition"
                    >
                      <Trash2 size={14} />
                    </button>
                  )}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

function SubmitView({
  form,
  setForm,
  categories,
  onCancel,
  onSubmit,
  onPhotoChange,
  photoProcessing,
  saving,
  saveError,
  fileInputRef,
  onUseLocation,
  username,
}) {
  const [locating, setLocating] = useState(false);
  const [locationError, setLocationError] = useState("");
  return (
    <form onSubmit={onSubmit} className="max-w-lg">
      <button type="button" onClick={onCancel} className="flex items-center gap-1 text-sm text-amber-700 mb-4 hover:underline">
        <ArrowLeft size={15} /> Cancel
      </button>
      <h2 className="text-lg font-bold text-amber-950 mb-1">Submit a new record</h2>
      <p className="text-sm text-neutral-500 mb-4 flex items-center gap-1">
        <User size={13} /> Posting as <span className="font-medium text-amber-900">{username}</span>
      </p>

      <div className="space-y-4">
        <div>
          <label className="block text-sm font-medium text-neutral-700 mb-1">Category</label>
          <select
            value={form.categoryChoice}
            onChange={(e) => setForm((f) => ({ ...f, categoryChoice: e.target.value, newCategory: "" }))}
            className="w-full border border-amber-200 rounded-lg px-3 py-2 text-sm"
          >
            <option value="">— Choose existing category —</option>
            {categories.map((c) => (
              <option key={c} value={c}>
                {c}
              </option>
            ))}
          </select>
          <p className="text-xs text-neutral-400 mt-1">or create a new one:</p>
          <input
            type="text"
            placeholder="New category name"
            value={form.newCategory}
            onChange={(e) => setForm((f) => ({ ...f, newCategory: e.target.value, categoryChoice: "" }))}
            className="w-full border border-amber-200 rounded-lg px-3 py-2 text-sm mt-1"
          />
          {(() => {
            const similar = findSimilarCategory(form.newCategory, categories);
            if (!similar) return null;
            return (
              <div className="mt-2 flex items-start gap-2 text-xs bg-amber-50 border border-amber-200 rounded-lg px-3 py-2">
                <span className="text-amber-700 flex-1">
                  This looks similar to an existing category, <strong>"{similar}"</strong>. Might already be the same record.
                </span>
                <button
                  type="button"
                  onClick={() => setForm((f) => ({ ...f, categoryChoice: similar, newCategory: "" }))}
                  className="text-amber-800 underline whitespace-nowrap flex-shrink-0"
                >
                  Use that one
                </button>
              </div>
            );
          })()}
        </div>

        <div>
          <label className="block text-sm font-medium text-neutral-700 mb-1">Record title</label>
          <input
            type="text"
            placeholder='e.g. "9.2% pint drunk at 4,200ft"'
            value={form.title}
            onChange={(e) => setForm((f) => ({ ...f, title: e.target.value }))}
            className="w-full border border-amber-200 rounded-lg px-3 py-2 text-sm"
          />
        </div>

        <div>
          <label className="block text-sm font-medium text-neutral-700 mb-1">
            Location <span className="text-neutral-400 font-normal">(optional)</span>
          </label>
          <input
            type="text"
            placeholder='e.g. "Newcastle" or "Ben Nevis summit"'
            value={form.locationLabel}
            onChange={(e) => setForm((f) => ({ ...f, locationLabel: e.target.value }))}
            className="w-full border border-amber-200 rounded-lg px-3 py-2 text-sm"
          />
          <p className="text-xs text-amber-700 bg-amber-50 border border-amber-200 rounded-lg px-2.5 py-2 mt-1">
            Privacy: if your photo has GPS data, or you use your current location, the exact coordinates are saved. They stay
            hidden for {LOCATION_DELAY_DAYS} days, then show publicly as a map pin. Don't share a location at or near your
            home. Any signed-in member can remove a location from a record later.
          </p>
          {form.latitude ? (
            <div className="flex items-center gap-3 mt-2">
              <p className="text-xs text-green-700 flex items-center gap-1">
                <MapPin size={13} />
                {form.locationFromPhoto
                  ? `Exact location found in your photo - hidden for ${LOCATION_DELAY_DAYS} days, then public`
                  : `Current location captured - hidden for ${LOCATION_DELAY_DAYS} days, then public`}
              </p>
              <button
                type="button"
                onClick={() => setForm((f) => ({ ...f, latitude: null, longitude: null, locationFromPhoto: false }))}
                className="text-xs text-red-600 underline whitespace-nowrap"
              >
                Remove location
              </button>
            </div>
          ) : (
            <button
              type="button"
              onClick={() => {
                setLocating(true);
                setLocationError("");
                onUseLocation(
                  (lat, lng) => {
                    setForm((f) => ({ ...f, latitude: lat, longitude: lng, locationFromPhoto: false }));
                    setLocating(false);
                  },
                  (message) => {
                    setLocationError(message);
                    setLocating(false);
                  }
                );
              }}
              disabled={locating}
              className="flex items-center gap-1.5 mt-2 text-xs border border-amber-300 text-amber-800 hover:bg-amber-50 disabled:opacity-60 px-2.5 py-1.5 rounded-lg font-medium"
            >
              {locating ? <Loader2 size={13} className="animate-spin" /> : <MapPin size={13} />}
              {locating ? "Getting location..." : "Use my current location"}
            </button>
          )}
          {locationError && <p className="text-xs text-red-600 mt-1">{locationError}</p>}
        </div>

        <div>
          <label className="block text-sm font-medium text-neutral-700 mb-1">
            Your email <span className="text-neutral-400 font-normal">(optional)</span>
          </label>
          <input
            type="email"
            value={form.holderEmail}
            onChange={(e) => setForm((f) => ({ ...f, holderEmail: e.target.value }))}
            placeholder="you@example.com"
            className="w-full border border-amber-200 rounded-lg px-3 py-2 text-sm"
          />
          <p className="text-xs text-neutral-400 mt-1">
            Only used to email you if someone else beats this specific record later. Leave blank if you'd rather not.
          </p>
        </div>

        <div>
          <label className="block text-sm font-medium text-neutral-700 mb-1">Why this is a record</label>
          <textarea
            rows={4}
            value={form.description}
            onChange={(e) => setForm((f) => ({ ...f, description: e.target.value }))}
            className="w-full border border-amber-200 rounded-lg px-3 py-2 text-sm"
            placeholder="How, where and when you drank it. If your record depends on the beer (like strength), say which beer and its strength. Name anyone who watched."
          />
        </div>

        <div>
          <label className="block text-sm font-medium text-neutral-700 mb-1">Photo evidence</label>
          <input
            ref={fileInputRef}
            type="file"
            accept="image/*"
            capture="environment"
            onChange={onPhotoChange}
            className="hidden"
          />
          <button
            type="button"
            onClick={() => fileInputRef.current && fileInputRef.current.click()}
            className="flex items-center gap-2 border border-amber-300 text-amber-800 hover:bg-amber-50 px-3 py-2 rounded-lg text-sm font-medium"
          >
            <Camera size={16} />
            {isMobileDevice() ? "Open camera" : "Choose photo"}
          </button>
          {isMobileDevice() && (
            <p className="text-xs text-neutral-400 mt-1">Prefer an existing photo? Your camera app usually has a gallery option too.</p>
          )}
          {photoProcessing && (
            <p className="text-xs text-neutral-400 mt-1 flex items-center gap-1">
              <Loader2 size={12} className="animate-spin" /> Processing photo...
            </p>
          )}
          {form.photoPreview && (
            <div className="relative mt-2 inline-block">
              <img src={form.photoPreview} alt="Preview" className="w-32 h-32 object-cover rounded-lg border border-amber-200" />
              <button
                type="button"
                onClick={() => {
                  setForm((f) => ({
                    ...f,
                    photo: null,
                    photoPreview: null,
                    ...(f.locationFromPhoto ? { latitude: null, longitude: null, locationFromPhoto: false } : {}),
                  }));
                  if (fileInputRef.current) fileInputRef.current.value = "";
                }}
                className="absolute -top-2 -right-2 bg-white border border-amber-300 rounded-full p-0.5"
              >
                <X size={14} />
              </button>
            </div>
          )}
        </div>

        {saveError && (
          <div className="text-sm bg-red-50 text-red-700 border border-red-200 rounded-lg px-3 py-2">{saveError}</div>
        )}

        <button
          type="submit"
          disabled={saving || photoProcessing}
          className="w-full bg-amber-800 hover:bg-amber-900 disabled:opacity-60 text-white px-4 py-2.5 rounded-lg text-sm font-semibold flex items-center justify-center gap-2"
        >
          {saving ? <Loader2 size={16} className="animate-spin" /> : <Upload size={16} />}
          {saving ? "Submitting..." : "Submit record"}
        </button>
      </div>
    </form>
  );
}
