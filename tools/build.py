import datetime
import os
import sys
import tomllib
from typing import Annotated, Literal

import jinja2
import pydantic

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT = os.path.join(ROOT, "_site")
PAGES = ("index.html", "sheet.html")


def unpunctuated(note):
    if note.endswith((".", "!", "?")):
        raise ValueError("should not end with punctuation")
    return note


Text = Annotated[str, pydantic.Field(min_length=1)]
Note = Annotated[Text, pydantic.AfterValidator(unpunctuated)]
Amount = Annotated[float, pydantic.Field(gt=0)]
Count = Annotated[int, pydantic.Field(gt=0)]


class Model(pydantic.BaseModel):
    model_config = pydantic.ConfigDict(extra="forbid", strict=True)


class Limits(Model):
    profiles: Text = None
    upload_gib: Amount = None
    download_gib: Amount = None
    ratio: Amount = None
    seed_size_gib: Amount = None
    seed_time_days: Amount = None
    uploads: Count = None
    personal_uploads: Count = None
    uploads_of: Text = None
    age_days: Amount = None
    any: Annotated[list[Requirements], pydantic.Field(min_length=2)] = None
    min: Annotated[int, pydantic.Field(ge=2)] = None
    notes: list[Note] = None

    @pydantic.model_validator(mode="after")
    def min_fits_any(self):
        if self.min and self.min > len(self.any or []):
            raise ValueError("min is higher than the number of alternatives in any")
        return self


class Requirements(Limits):
    class_: Text = pydantic.Field(None, alias="class")


class UserClass(Limits):
    name: Text
    updated: datetime.date = None


class Route(Requirements):
    to: Text
    forum: Text | Literal[False] = None
    updated: datetime.date = None


class Join(Model):
    method: Text
    url: Text


class Tracker(Model):
    name: Text
    invite_routes: bool = None
    invite_forum: bool = None
    join: Join = None
    updated: datetime.date = None
    routes_updated: datetime.date = None
    notes: list[Note] = None
    forum: list[Requirements] = []
    class_: list[UserClass] = pydantic.Field([], alias="class")
    route: list[Route] = []


REQ_KEYS = {f.alias or name for name, f in Requirements.model_fields.items()}

DAY_UNITS = (("year", 365), ("month", 30), ("week", 7), ("day", 1))
problems = []
warnings = []


def plural(n, word):
    return f"{n:g} {word}" + ("" if n == 1 else "s")


def fmt_days(days):
    whole = int(days)
    hours = round((days - whole) * 24)
    y, rest = divmod(whole, 365)
    m, d = divmod(rest, 30)
    options = [[(n, u) for n, u in ((y, "year"), (m, "month"), (d, "day")) if n]]
    options.append([(n, u) for n, u in ((y, "year"), (m, "month"), (d // 7, "week"), (d % 7, "day")) if n])
    if whole and whole % 30 == 0:
        options.append([(whole // 30, "month")])
    if whole and whole % 7 == 0 and (d or not y):
        options.append([(whole // 7, "week")])
    unit_size = dict(DAY_UNITS)
    best = min(options, key=lambda p: (len(p), -unit_size[p[0][1]] if p else 0, sum(n for n, _ in p)))
    parts = [plural(n, u) for n, u in best]
    if hours:
        parts.append(plural(hours, "hour"))
    return " ".join(parts)


def fmt_size(gib):
    for unit, factor in (("TiB", 1024), ("GiB", 1), ("MiB", 1 / 1024)):
        value = gib / factor
        if unit == "MiB" or (value >= 1 and round(value, 2) == value):
            return f"{value:g}{unit}"


def fmt_ratio(r):
    return f"{r:.1f}" if r == round(r, 1) else f"{r:g}"


def class_ref(name, defs):
    if defs and name in defs:
        return f"{name} user class ({defs.pop(name)})"
    return f"{name} user class"


def class_choice(alts, defs):
    if defs and any(a["class"] in defs for a in alts):
        return " or ".join(class_ref(a["class"], defs) for a in alts)
    return " or ".join(a["class"] for a in alts) + " user class"


def atoms(req, defs=None):
    out = []
    if "profiles" in req:
        out.append((0, req["profiles"]))
    if "class" in req:
        out.append((1, class_ref(req["class"], defs)))
    if "upload_gib" in req:
        out.append((2, f"{fmt_size(req['upload_gib'])} upload"))
    if "download_gib" in req:
        out.append((2, f"{fmt_size(req['download_gib'])} download"))
    if "ratio" in req:
        out.append((3, f"{fmt_ratio(req['ratio'])} ratio"))
    if "seed_size_gib" in req:
        out.append((4, f"{fmt_size(req['seed_size_gib'])} seed size"))
    if "seed_time_days" in req:
        out.append((4, f"{fmt_days(req['seed_time_days'])} average seed time"))
    of = req.get("uploads_of")
    if "uploads" in req:
        n = req["uploads"]
        out.append((5, f"{n} {of + ' ' if of else ''}torrent{'' if n == 1 else 's'} uploaded"))
    if "personal_uploads" in req:
        n = req["personal_uploads"]
        out.append((5, f"{n} personal {of + ' ' if of else ''}upload{'' if n == 1 else 's'}"))
    if "age_days" in req:
        out.append((6, f"{fmt_days(req['age_days'])} account age"))
    if "any" in req:
        out.append(min_atom(req["any"], req["min"], defs) if "min" in req else any_atom(req["any"], defs))
    for note in req.get("notes", []):
        out.append((7, note))
    out.sort(key=lambda a: a[0])
    return out


def only_class(req):
    return set(req) == {"class"}


def min_atom(alts, n, defs=None):
    texts = [" and ".join(t for _, t in atoms(a, defs)) for a in alts]
    return 8, f"additionally {n} of: {', '.join(texts[:-1])}, or {texts[-1]}"


def any_atom(alts, defs=None):
    rank = min((a[0] for alt in alts for a in atoms(alt)), default=7)
    if all(only_class(a) for a in alts):
        return rank, class_choice(alts, defs)
    texts = []
    for alt in alts:
        rest = dict(alt)
        lead = []
        if "any" in alt and all(only_class(a) for a in alt["any"]):
            lead = [class_choice(alt["any"], defs)]
            del rest["any"]
        texts.append(" and ".join(lead + [t for _, t in atoms(rest, defs)]))
    return rank, ", or ".join(texts)


def sentences(req, defs=None):
    return " ".join(t[0].upper() + t[1:] + "." for _, t in atoms(req, defs))


def class_list(req):
    parts = []
    for rank, text in atoms({k: v for k, v in req.items() if k != "any"}):
        parts.append((rank, text))
    if "any" in req:
        alts = req["any"]
        if any(len(atoms(a)) > 1 for a in alts):
            text = "either " + ", or ".join(" and ".join(t for _, t in atoms(a)) for a in alts)
        else:
            text = " or ".join(atoms(a)[0][1] for a in alts)
        parts.append((min(atoms(a)[0][0] for a in alts), text))
    parts.sort(key=lambda a: a[0])
    return ", ".join(t for _, t in parts)


def wait_info(req, classes):
    found, complete = [], True
    if "age_days" in req:
        found.append(req["age_days"])
    if "class" in req:
        cls = classes.get(req["class"])
        if cls is None:
            complete = False
        else:
            w, ok = wait_info(cls, classes)
            complete = complete and ok
            if w is not None:
                found.append(w)
    if "any" in req:
        k = req.get("min", 1)
        alts = [wait_info(a, classes) for a in req["any"]]
        v = sorted(w or 0 for w, _ in alts)[k - 1]
        found.append(v)
        if sum(1 for w, ok in alts if ok and (w or 0) <= v) < k:
            complete = False
    return (max(found) if found else None), complete


def forum_wait(forum, classes):
    if forum is None:
        return 0, False
    w, ok = wait_info(forum, classes)
    return w or 0, ok


def requirements_text(req, classes, base, defs=None):
    choices = []
    if "any" in req and "min" not in req:
        common = {k: v for k, v in req.items() if k != "any"}
        base = max(base, wait_info(common, classes)[0] or 0)
        for o in req["any"]:
            w, known = wait_info(o, classes)
            choices.append((not known, max(base, w or 0), o))
    if len({w for _, w, _ in choices}) < 2:
        return sentences(req, defs)
    lines = [sentences(common, defs)] if common else []
    lines.append("One of:")
    for unknown, w, o in sorted(choices, key=lambda c: c[:2]):
        text = " and ".join(t for _, t in atoms(o, defs))
        if w and not unknown and o.get("age_days") != w:
            text += f" ({fmt_days(w)})"
        lines.append(text[0].upper() + text[1:])
    return "<br>".join(lines)


def check(where, t):
    try:
        Tracker.model_validate(t)
    except pydantic.ValidationError as e:
        for error in e.errors():
            path, table = [where], t
            for key in error["loc"]:
                table = table[key] if isinstance(table, list) or isinstance(table, dict) and key in table else None
                if isinstance(key, int):
                    label = table.get("to") or table.get("name") if isinstance(table, dict) else None
                    path[-1] += f" {label or key + 1}"
                else:
                    path.append(key)
            problems.append(f"{': '.join(path)}: {error['msg']}")


def cutoff():
    today = datetime.date.today()
    return datetime.date(today.year - 2, today.month, 1)


def stale(table, limit):
    return type(table.get("updated")) is datetime.date and table["updated"] < limit


def stale_check(where, t):
    limit = cutoff()
    if (t.get("forum") or t.get("class")) and "updated" not in t:
        warnings.append(f"{where}: forum and class info has no updated date")
    elif stale(t, limit):
        warnings.append(f"{where}: forum and class info last updated {t['updated']}, over 2 years ago")
    for c in t.get("class", []):
        if stale(c, limit):
            warnings.append(f"{where}: class {c.get('name')!r} last updated {c['updated']}, over 2 years ago")
    undated = [r.get("to") for r in t.get("route", []) if "updated" not in r]
    if undated:
        warnings.append(f"{where}: routes with no updated date: {', '.join(map(str, undated))}")
    old = {}
    for r in t.get("route", []):
        if stale(r, limit):
            old.setdefault(r["updated"], []).append(r.get("to"))
    if old:
        total = sum(len(v) for v in old.values())
        groups = "; ".join(f"{d}: {', '.join(v)}" for d, v in sorted(old.items()))
        warnings.append(f"{where}: {total} route{'' if total == 1 else 's'} last updated over 2 years ago ({groups})")


LIMIT_KEYS = ("upload_gib", "download_gib", "ratio", "seed_size_gib", "seed_time_days", "uploads", "personal_uploads")


def redundant_check(where, t):
    classes = {c["name"]: c for c in t.get("class", [])}
    for r in t.get("route", []):
        to = f"{where}: route to {r.get('to')}"
        i = route_forum(t, r)
        forum = t["forum"][i] if i is not None else None
        if forum:
            fc = forum.get("class")
            covered = {k: v for k, v in classes.get(fc, {}).items() if k in REQ_KEYS}
            covered.update({k: v for k, v in forum.items() if k in REQ_KEYS})
            if fc and r.get("class") == fc:
                warnings.append(f"{to} repeats the invite forum class {fc!r}")
            if fc and any(a == {"class": fc} for a in r.get("any", [])):
                warnings.append(f"{to} lists {fc!r} in any, which the invite forum already requires")
            for k in LIMIT_KEYS:
                if k in r and k in covered and r[k] <= covered[k] and r.get("uploads_of") == covered.get("uploads_of"):
                    warnings.append(f"{to} has {k} = {r[k]:g}, already covered by the invite forum ({covered[k]:g})")
            w, ok = forum_wait(forum, classes)
            if "age_days" in r and ok and r["age_days"] <= w:
                warnings.append(f"{to} has age_days = {r['age_days']:g}, already covered by the invite forum ({w:g})")
        if "age_days" in r and r.get("class") in classes:
            w, ok = wait_info(classes[r["class"]], classes)
            if w is not None and r["age_days"] <= w:
                warnings.append(f"{to} has age_days = {r['age_days']:g}, already covered by class {r['class']!r} ({w:g})")


def load():
    folder = os.path.join(ROOT, "trackers")
    data = {}
    for fn in sorted(os.listdir(folder), key=str.lower):
        if fn.endswith(".toml"):
            where = f"trackers/{fn}"
            try:
                with open(os.path.join(folder, fn), "rb") as f:
                    t = tomllib.load(f)
            except ValueError as e:
                problems.append(f"{where}: {e}")
                continue
            check(where, t)
            if problems:
                continue
            if "routes_updated" in t:
                for r in t.get("route", []):
                    r.setdefault("updated", t["routes_updated"])
            data[fn[:-5]] = t
    return data


def forum_text(forum, i, classes):
    lead = "Invite forum unlocks with" if i == 0 else "Additional invite forum unlocks with"
    extra = {k: v for k, v in forum.items() if k in REQ_KEYS and k not in ("class", "any")}
    if "class" in forum:
        name = forum["class"]
        if extra:
            line = f"{lead} {name} user class and {' and '.join(t for _, t in atoms(extra))}."
            if name in classes and class_list(classes[name]):
                line += f" {name} user class: {class_list(classes[name])}."
        elif name in classes and class_list(classes[name]):
            line = f"{lead} {name} user class: {class_list(classes[name])}."
        else:
            line = f"{lead} {name} user class."
        return [line], {name}
    if "any" in forum and all(only_class(a) for a in forum["any"]):
        names = [a["class"] for a in forum["any"]]
        lines = [f"{lead} {' or '.join(names)} user class."]
        lines += [f"{n} user class: {class_list(classes[n])}." for n in names if n in classes and class_list(classes[n])]
        return lines, {n for n in names if n in classes}
    if set(extra) == {"notes"} and "any" not in forum:
        return [f"{lead} {' and '.join(forum['notes'])}."], set()
    if extra or "any" in forum:
        return [f"{lead}: {class_list({k: v for k, v in forum.items() if k in REQ_KEYS})}."], set()
    return [], set()


def class_names(req):
    names = [req["class"]] if "class" in req else []
    for alt in req.get("any", []):
        names += class_names(alt)
    return names


def route_forum(t, r):
    forums = t.get("forum", [])
    if r.get("forum") is False:
        return None
    if "forum" in r:
        return next((i for i, f in enumerate(forums) if f.get("class") == r["forum"]), None)
    return 0 if forums else None


def route_explained(t, r, base):
    classes = {c["name"]: c for c in t.get("class", [])}
    lines = ["No invite forum."] if t.get("invite_forum") is False else []
    i = route_forum(t, r)
    shown = set()
    if i is not None:
        text, shown = forum_text(t["forum"][i], i, classes)
        lines += text
    defs = {n: class_list(classes[n]) for n in class_names(r) if n in classes and n not in shown and class_list(classes[n])}
    reqs = {k: v for k, v in r.items() if k in REQ_KEYS}
    if reqs:
        lines.append(requirements_text(reqs, classes, base, defs))
    return "<br>".join(lines)


def tracker_info(t):
    classes = {c["name"]: c for c in t.get("class", [])}
    blocks = []
    if t.get("invite_routes") is False:
        blocks.append("No invite routes." if "join" in t else "Not recruiting.")
    if t.get("invite_forum") is False:
        blocks.append("No invite forum.")
    shown = set()
    forum_lines = []
    for i, forum in enumerate(t.get("forum", [])):
        text, names = forum_text(forum, i, classes)
        forum_lines += text
        shown |= names
    if forum_lines:
        blocks.append("<br>".join(forum_lines))
    if "join" in t:
        j = t["join"]
        blocks.append(f'Open to join through <a href="{j["url"]}">{j["method"]}</a>.')
    others = []
    for c in t.get("class", []):
        if c["name"] in shown or not class_list(c):
            continue
        others.append(f"{c['name']} user class: {class_list(c)}.")
    if others:
        blocks.append("<br>".join(others))
    if "notes" in t:
        blocks.append("<br>".join(n[0].upper() + n[1:] + "." for n in t["notes"]))
    return "<br><br>".join(blocks) or "No additional information."


def build(data):
    nodes, edges = [], []
    linked = {r.get("to") for t in data.values() for r in t.get("route", [])}
    for abbr, t in data.items():
        if not t.get("route") and abbr not in linked:
            warnings.append(f"trackers/{abbr}.toml: isolated, no routes in or out")
        where = f"trackers/{abbr}.toml"
        for r in t.get("route", []):
            if "forum" in r and r["forum"] is not False and route_forum(t, r) is None:
                problems.append(f"{where}: route to {r.get('to')} names unknown forum {r['forum']!r}")
            if r.get("to") not in data:
                problems.append(f"{where}: route to unknown tracker {r.get('to')!r}")
        defined = {c.get("name") for c in t.get("class", [])}
        used = {}
        for f in t.get("forum", []):
            for name in class_names(f):
                used.setdefault(name, []).append("its invite forum")
        for r in t.get("route", []):
            for name in class_names(r):
                used.setdefault(name, []).append(f"route to {r.get('to')}")
        for name, where_used in used.items():
            if name not in defined:
                warnings.append(f"{where}: class {name!r} is not defined (used by {', '.join(dict.fromkeys(where_used))})")
        stale_check(where, t)
        redundant_check(where, t)
        node = {"id": abbr, "name": t.get("name", abbr), "title": f"{abbr} ({t.get('name', abbr)})", "info": tracker_info(t)}
        if "join" in t:
            node["direct"] = True
        if t.get("invite_routes") is False:
            node["noinvites"] = True
        if type(t.get("updated")) is datetime.date:
            node["checked"] = checked(t["updated"])
        nodes.append(node)

    for abbr, t in data.items():
        classes = {c["name"]: c for c in t.get("class", [])}
        forums = {f.get("class"): f for f in t.get("forum", []) if f.get("class")}
        first = t.get("forum", [None])[0]
        routes = t.get("route", [])
        has_any_text = any(set(r) & (REQ_KEYS | {"forum"}) for r in routes)
        for r in routes:
            if r.get("forum") is False:
                base, base_known = 0, True
            else:
                forum = forums.get(r["forum"]) if "forum" in r else first
                base, base_known = forum_wait(forum, classes)
            own, own_known = wait_info(r, classes)
            days = max(base, own or 0)
            unknown = not (base_known and own_known)
            reqs = {k: v for k, v in r.items() if k in REQ_KEYS}
            text = requirements_text(reqs, classes, base) if reqs else ""
            if r.get("forum"):
                note = f"Thread is in the {r['forum']} invite forum."
                text = f"{text}<br>{note}" if text else note
            if not text:
                text = "No additional requirements." if has_any_text else "No data yet."
            if unknown:
                wait = f"at least {fmt_days(days)}" if days else "unknown wait"
            else:
                wait = fmt_days(days) or "0 days"
            edge = {"source": abbr, "target": r["to"], "title": f"{abbr} \u2192 {r['to']} ({wait})", "info": text, "days": days}
            if type(r.get("updated")) is datetime.date:
                edge["checked"] = checked(r["updated"])
            explained = route_explained(t, r, base) or text
            if explained != text:
                edge["explained"] = explained
            if unknown:
                edge["unknown"] = True
            edges.append(edge)
    return nodes, edges


def checked(d):
    return f"{('Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec')[d.month - 1]} {d.year}"


def sheet_sections(nodes, edges):
    out = {}
    for e in edges:
        out.setdefault(e["source"], []).append(e)
    shown = [n for n in nodes if n["id"] in out]
    shown += [n for n in nodes if n["id"] not in out]
    return [{"node": n, "routes": sorted(out.get(n["id"], []), key=lambda e: e["target"].lower())} for n in shown]


def render(nodes, edges):
    env = jinja2.Environment(
        loader=jinja2.FileSystemLoader(os.path.join(ROOT, "templates")),
        autoescape=True,
        trim_blocks=True,
        lstrip_blocks=True,
        keep_trailing_newline=True,
    )
    env.policies["json.dumps_kwargs"] = {"ensure_ascii": False}
    sections = sheet_sections(nodes, edges)
    os.makedirs(OUT, exist_ok=True)
    for name in PAGES:
        page = env.get_template(name).render(nodes=nodes, edges=edges, sections=sections)
        with open(os.path.join(OUT, name), "w", encoding="utf-8") as f:
            f.write(page)
        print(f"_site/{name} built")


def main():
    data = load()
    nodes, edges = ([], []) if problems else build(data)
    for w in warnings:
        print("warning:", w)
    for p in problems:
        print("problem:", p)
    if problems:
        sys.exit(1)
    render(nodes, edges)


if __name__ == "__main__":
    main()
