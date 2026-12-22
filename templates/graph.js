const cy = cytoscape({
	container: document.getElementById("cy"),
	elements,
	style
});

const layout = {
	"name": "trackers",
	fit: true
};

// Options: Abbreviate tracker names
const abbrev = document.getElementById("abbrev");
const updateAbbrev = () => {
	cy.style()
		.selector("node")
		.style({
			"label": abbrev.checked ? "data(id)" : "data(name)",
		})
		.update();
};
abbrev.addEventListener("change", () => {
	updateAbbrev();
	cy.layout(layout).run();
});
updateAbbrev();

// Options: Remove dead ends
const core = cy.elements().tarjanStronglyConnected().components
	.reduce((a, b) => b.nodes().length > a.nodes().length ? b : a).nodes();
const deadends = cy.nodes().filter(n => !core.has(n) && n.successors().nodes().intersection(core).length === 0);
deadends.addClass("deadend");
cy.nodes().edgesTo(deadends).addClass("deadend");

const pathonly = document.getElementById("pathonly");
const nodeadends = document.getElementById("nodeadends");
const hiddenIds = () => cy.$(".hide").map(e => e.id()).join(",");
const updateDeadends = force => {
	const before = hiddenIds();
	cy.elements().removeClass("hide");

	if (nodeadends.checked)
		cy.$(".deadend[!path]").addClass("hide");

	if (pathonly.checked)
		cy.$("[!path]").addClass("hide");

	if (force === true || hiddenIds() !== before) {
		cy.layout(layout).run();
		cy.layout(layout).run();
	}
};

pathonly.addEventListener("change", updateDeadends);
nodeadends.addEventListener("change", updateDeadends);

// Layout
let _inNodes_cache = {};
const inNodes = node => _inNodes_cache[node.id()] || (_inNodes_cache[node.id()] = node.incomers().sources());
const outNodes = node => node.outgoers().targets();

function TrackerLayout(options) {
	this.options = options;
}

TrackerLayout.prototype.avsdf = function(coll) {
	const md = eles => eles;

	const conns = coll.map(node => inNodes(node).union(outNodes(node)).and(coll));
	const conn = node => conns[coll.indexOf(node)];

	const order = [];
	for (const start of coll.toArray().sort((a, b) => conn(a).length - conn(b).length)) {
		const s = [start];

		while (s.length > 0) {
			const v = s.pop();
			if (order.indexOf(v.id()) === -1) {
				order.push(v.id());

				const bydeg = conn(v).sort((a,b) => conn(b).length - conn(a).length);
				for (const v2 of bydeg) {
					s.push(v2);
				}
			}
		}
	}

	return order;
}

TrackerLayout.prototype.run = function() {
	const eles = this.options.eles;
	const nodes = eles.nodes().filter(x => x.visible());

	const clusters = {
		"chinese": [
			nodes.$id("DIC"),
			nodes.$id("GPW"),
			nodes.$id("OB"),
			nodes.$id("OpenCD"),
			nodes.$id("M-Team"),
			nodes.$id("PTer"),
			nodes.$id("U2"),
			nodes.$id("KamePT"),
		],
		"central": [
			nodes.$id("RED"),
		]
	};

	let chi = cy.collection(clusters["chinese"]);
	nodes.leaves().filter(node => inNodes(node).length > 0 && chi.has(inNodes(node))).forEach(node => {
		clusters["chinese"].push(node);
	});

	chi = cy.collection(clusters["chinese"]);

	nodes.filter(node => outNodes(outNodes(node)).length > 2 && !chi.has(node)).forEach(node => {
		clusters["central"].push(node);
	});

	let cen = cy.collection(clusters["central"]);
	let cc = cen.union(chi);

	let done = cc;
	for (const node of cc) {
		let out = outNodes(node).not(cc);
		out = out.filter(n => {
			return inNodes(n).length === 1;
		}).union(node);

		if (out.length > 1) {
			clusters[node.id()] = out;
			done = done.union(out);
		}
	}

	const positions = {};
	const circle = (coll, c, r, key, o = {x: 0, y: 0}) => {
		const order = this.avsdf(coll);
		const ang = 2 * Math.PI / order.length;
		let start = 0;

		if (key) {
			start = Math.atan2(o.y - c.y, o.x - c.x) - order.indexOf(key) * ang;

			const angle = Math.atan2(c.y - o.y, c.x - o.x);
			c = {
				x: c.x + Math.cos(angle) * r,
				y: c.y + Math.sin(angle) * r
			}
		}

		for (let i = 0; i < order.length; ++i) {
			let a = start + i * ang;

			positions[order[i]] = {
				x: c.x + r * Math.cos(a),
				y: c.y + r * Math.sin(a)
			}
		};
	};

	const r1 = 35*cen.length;
	const r2 = 15*chi.length
	circle(cen, {x: 0, y: 0}, r1);
	const chiCentre = {x: 200+r1+r2, y: 0};
	circle(chi, chiCentre, r2);

	for (const key of Object.keys(clusters)) {
		if (!Array.isArray(clusters[key])) {
			circle(clusters[key], positions[key], 15 * clusters[key].length, key, chi.has(nodes.$id(key)) ? chiCentre : undefined);
		}
	}

	const avg = coll => {
		let sum = coll.reduce((acc,n) => {
			let p = positions[n.id()];
			return {
				x: acc.x + p.x,
				y: acc.y + p.y
			};
		}, { x: 0, y: 0 });

		return {
			x: sum.x / coll.length,
			y: sum.y / coll.length
		};
	}

	const placed = coll => coll.filter(n => positions[n.id()] !== undefined);
	const isolated = nodes.filter(n => inNodes(n).length === 0 && outNodes(n).length === 0);
	const row = [];

	let left = nodes.not(nodes.leaves()).not(cc);
	while (left.length > 0) {
		const node = placed(left)[0] || left.filter(n => placed(inNodes(n)).length > 0)[0];
		if (!node) {
			left.forEach(n => row.push(n));
			break;
		}

		if (positions[node.id()] === undefined) {
			positions[node.id()] = avg(placed(inNodes(node)));
		}

		const out = outNodes(node).not(cc).filter(n => inNodes(n).length === 1).union(node);
		if (out.length > 1) {
			circle(out, positions[node.id()], 20 * out.length, node.id());
		}

		left = left.not(node);
	}

	for (let leaf of nodes.leaves().not(isolated).filter(leaf => !(leaf.id() in positions))) {
		const from = placed(inNodes(leaf));
		if (from.length > 0) {
			positions[leaf.id()] = avg(from);
		} else {
			row.push(leaf);
		}
	}

	isolated.forEach(n => row.push(n));

	if (row.length > 0) {
		const ps = Object.values(positions);
		const minX = ps.length ? Math.min(...ps.map(p => p.x)) : 0;
		const maxX = ps.length ? Math.max(...ps.map(p => p.x)) : 0;
		const maxY = ps.length ? Math.max(...ps.map(p => p.y)) : 0;
		const gap = 80;
		const x0 = (minX + maxX) / 2 - (row.length - 1) * gap / 2;

		row.sort((a, b) => a.id().localeCompare(b.id())).forEach((n, i) => {
			positions[n.id()] = { x: x0 + i * gap, y: maxY + 250 };
		});
	}

	const extent = n => {
		const b = n.boundingBox({ includeEdges: false }), p = n.position();
		return { x1: b.x1 - p.x, x2: b.x2 - p.x, y1: b.y1 - p.y, y2: b.y2 - p.y };
	};
	const extents = {};
	nodes.forEach(n => extents[n.id()] = extent(n));
	const fixed = cc.union(cy.collection(row));
	const all = nodes.map(n => ({ p: positions[n.id()], e: extents[n.id()], free: !fixed.has(n) }));
	const gap = 4;
	for (let pass = 0; pass < 100; ++pass) {
		let moved = false;
		for (let i = 0; i < all.length; ++i) {
			for (let j = i + 1; j < all.length; ++j) {
				const a = all[i], b = all[j];
				if (!a.free && !b.free) continue;
				const ka = a.free ? (b.free ? 0.5 : 1) : 0;
				const kb = b.free ? (a.free ? 0.5 : 1) : 0;

				const pa = a.p, pb = b.p;
				const dx = Math.min(pa.x + a.e.x2, pb.x + b.e.x2) - Math.max(pa.x + a.e.x1, pb.x + b.e.x1) + gap;
				if (dx <= 0.5) continue;
				const dy = Math.min(pa.y + a.e.y2, pb.y + b.e.y2) - Math.max(pa.y + a.e.y1, pb.y + b.e.y1) + gap;
				if (dy <= 0.5) continue;

				if (dx < dy) {
					const s = pa.x !== pb.x ? Math.sign(pa.x - pb.x) : 1;
					pa.x += s * dx * ka;
					pb.x -= s * dx * kb;
				} else {
					const s = pa.y !== pb.y ? Math.sign(pa.y - pb.y) : 1;
					pa.y += s * dy * ka;
					pb.y -= s * dy * kb;
				}
				moved = true;
			}
		}
		if (!moved) break;
	}

	nodes.layoutPositions(this, this.options, n => positions[n.id()]);

	return this;
}

cytoscape("layout", "trackers", TrackerLayout);

document.getElementById("relayout").addEventListener("click", () => {
	cy.layout(layout).run();
});
updateDeadends(true);

// Additional route info
const { computePosition, autoUpdate, offset, flip, shift, arrow } = FloatingUIDOM;
let shownTooltip = null;

function elementRef(ele) {
	return {
		contextElement: cy.container(),
		getBoundingClientRect: () => {
			const c = cy.container().getBoundingClientRect();
			let x, y, w = 3, h = 3;
			if (ele.isNode()) {
				w = ele.renderedWidth();
				h = ele.renderedHeight();
				x = ele.renderedPosition().x - w / 2;
				y = ele.renderedPosition().y - h / 2;
			} else {
				const m = ele.midpoint(), pan = cy.pan(), zoom = cy.zoom();
				x = m.x * zoom + pan.x;
				y = m.y * zoom + pan.y;
			}
			x += c.left;
			y += c.top;
			return { x: x, y: y, left: x, top: y, width: w, height: h, right: x + w, bottom: y + h };
		}
	};
}

function showTooltip(reference, content) {
	removeTooltip();

	const box = document.createElement("div");
	const tip = document.createElement("div");
	const text = document.createElement("div");
	box.className = "tooltip";
	tip.className = "tooltip-arrow";
	text.className = "tooltip-content";
	text.innerHTML = content;
	box.append(tip, text);
	document.body.append(box);

	const update = () => computePosition(reference, box, {
		placement: "bottom",
		middleware: [
			offset(10),
			flip({ padding: 5 }),
			shift({ padding: { top: 2, bottom: 2, left: 5, right: 5 } }),
			arrow({ element: tip, padding: 3 })
		]
	}).then(({ x, y, placement, middlewareData }) => {
		box.dataset.placement = placement;
		box.style.left = x + "px";
		box.style.top = y + "px";
		tip.style.left = (middlewareData.arrow.x ?? 0) + "px";
	});

	shownTooltip = { box: box, stop: autoUpdate(reference, box, update, { animationFrame: true }) };
	box.getBoundingClientRect();
	box.classList.add("shown");
}

const routeText = e => e.data("title") + "<br>" + (showtrackerinfo.checked && e.data("explained") || e.data("info"));

function removeTooltip() {
	if (shownTooltip) {
		shownTooltip.stop();
		shownTooltip.box.remove();
		shownTooltip = null;
	}
}

cy.on("tap", (evt) => {
	let tgt = evt.target;
	if (tgt.isEdge && tgt.isEdge()) {
		const checked = tgt.data("checked");
		showTooltip(elementRef(tgt), routeText(tgt) + (checked ? "<br><br>Last checked " + checked : ""));
	} else if (tgt.isNode && tgt.isNode()) {
		const data = tgt.data();
		showTooltip(elementRef(tgt), data.title + "<br>" + data.info + (data.checked ? "<br><br>Last checked " + data.checked : ""));
	} else {
		removeTooltip();
	}
});

// Pathfinding
const sourceSelect = document.getElementById("source-select");
const targetSelect = document.getElementById("target-select");
const unknownwait = document.getElementById("unknownwait");
const fewest = document.getElementById("fewest");
const showtrackerinfo = document.getElementById("showtrackerinfo");

const lastPicked = { "source-select": "RED", "target-select": "RED" };
const mineBox = document.getElementById("mine");
const mine = new Set();
try {
	for (const id of JSON.parse(localStorage.getItem("mytrackers")) || [])
		if (cy.$id(id).length)
			mine.add(id);
} catch (e) {}
const updateMine = () => {
	try {
		localStorage.setItem("mytrackers", JSON.stringify([...mine]));
	} catch (e) {}
};
const canPick = (select, value) => [...select.options].some(o => o.value == value);
const totalDays = edges => edges.reduce((s, e) => s + e.data("days"), 0);
const longest = 1 + totalDays(cy.edges());
const pathfind = (ev) => {
	removeTooltip();

	const changed = ev && ev.target;
	if (changed === sourceSelect || changed === targetSelect) {
		const other = changed === sourceSelect ? targetSelect : sourceSelect;
		if (changed.value != "any")
			lastPicked[changed.id] = changed.value;
		else if (other.value == "any")
			other.value = canPick(other, lastPicked[changed.id]) ? lastPicked[changed.id] : lastPicked[other.id];
		if (other.value != "any")
			lastPicked[other.id] = other.value;
	}

	mineBox.style.display = sourceSelect.value == "mine" ? "" : "none";
	cy.nodes().forEach(n => n.toggleClass("mine", sourceSelect.value == "mine" && mine.has(n.id())));
	const roots = sourceSelect.value == "mine" ? cy.nodes(".mine") : cy.$id(sourceSelect.value);
	if (sourceSelect.value == "mine" && roots.empty()) {
		document.getElementById("pathdesc").innerHTML = "No trackers picked.";
		cy.batch(() => {
			cy.elements().forEach(n => n.data("path", false));
			if (targetSelect.value != "any")
				cy.$id(targetSelect.value).data("path", true);
		});
		updateDeadends();
		return;
	}

	if (sourceSelect.value == "any" || targetSelect.value == "any") {
		const end = sourceSelect.value == "any" ? cy.$id(targetSelect.value) : roots;
		const routes = sourceSelect.value == "any" ? end.incomers() : end.outgoers();
		const sorted = routes.edges().sort((a, b) => a.data("days") - b.data("days") || !!a.data("unknown") - !!b.data("unknown") || a.data("title").localeCompare(b.data("title")));
		document.getElementById("pathdesc").innerHTML = sorted.length ? sorted.map(e => e.data("title")).join("<br>") : "No direct routes.";
		cy.batch(() => {
			cy.elements().forEach(n => n.data("path", false));
			end.data("path", true);
			routes.forEach(n => n.data("path", true));
		});
		updateDeadends();
		return;
	}

	if (sourceSelect.value == "mine" && roots.has(cy.$id(targetSelect.value))) {
		document.getElementById("pathdesc").innerHTML = "You're already on " + cy.$id(targetSelect.value).data("name") + ".";
		cy.batch(() => {
			cy.elements().forEach(n => n.data("path", false));
			cy.$id(targetSelect.value).data("path", true);
		});
		updateDeadends();
		return;
	}

	const step = fewest.checked ? longest : 0;
	const penalty = longest * (fewest.checked ? cy.nodes().length + 1 : 1);
	const search = (eles, extra, root) => eles.aStar({
		root: root,
		goal: cy.$id(targetSelect.value),
		weight: (edge) => edge.data("days") + step + (edge.data("unknown") ? extra : 0),
		directed: true
	});

	let best = null;
	roots.forEach(root => {
		let res = search(unknownwait.checked ? cy.elements() : cy.elements().not("edge[?unknown]"), 0, root);
		let fell = false;
		if (!res.found && !unknownwait.checked) {
			res = search(cy.elements(), penalty, root);
			fell = true;
		}
		if (res.found && (!best || fell < best.fell || fell == best.fell && res.distance < best.res.distance))
			best = { res, fell };
	});
	const res = best ? best.res : { found: false };

	if (!res.found) {
		showTooltip(document.getElementById("pathfind"), "No path found.");

		document.getElementById("pathdesc").innerHTML = "";
		cy.batch(() => {
			cy.elements().forEach(n => n.data("path", false));
			roots.union(cy.$id(targetSelect.value)).forEach(n => n.data("path", true));
			updateDeadends();
		});
		return;
	}

	const wait = (d, unknown) => (unknown ? (d > 0 ? "at least " : "") : "") + (unknown && d === 0 ? "unknown" : d + (d === 1 ? " day" : " days"));

	if (res.path.length <= 1)
		document.getElementById("pathdesc").innerHTML = "";
	else
		document.getElementById("pathdesc").innerHTML = res.path.nodes().map(n => n.data("name")).join(" → ")
			+ "<br><br>" + res.path.edges().map(routeText).join("<br><br>") + "<br><br>Total: " + wait(totalDays(res.path.edges()), res.path.edges("[?unknown]").length > 0)
			+ "<br>" + res.path.edges().length + (res.path.edges().length === 1 ? " tracker" : " trackers") + " to join";

	cy.batch(() => {
		cy.elements().forEach(n => n.data("path", false));
		res.path.forEach(n => n.data("path", true));
		updateDeadends();
	});
};

const setupPathfindSelect = (n, select) => {
	n.forEach(node => {
		select.add(new Option(node.id() + ": " + node.data().name, node.id()));
	});

	select.addEventListener("change", pathfind);
};

setupPathfindSelect(cy.nodes().not(cy.nodes().leaves()), sourceSelect);
setupPathfindSelect(cy.nodes(), targetSelect);
unknownwait.addEventListener("change", pathfind);
fewest.addEventListener("change", pathfind);
document.getElementById("swap").addEventListener("click", () => {
	const from = sourceSelect.value, to = targetSelect.value;
	if (!canPick(targetSelect, from)) {
		showTooltip(document.getElementById("swap"), "My trackers can only be a source.");
		return;
	}
	if (!canPick(sourceSelect, to)) {
		showTooltip(document.getElementById("swap"), cy.$id(to).data("name") + " has no routes out, so it can't be a source.");
		return;
	}
	sourceSelect.value = to;
	targetSelect.value = from;
	for (const select of [sourceSelect, targetSelect])
		if (select.value != "any")
			lastPicked[select.id] = select.value;
	pathfind();
});
showtrackerinfo.addEventListener("change", pathfind);
cy.nodes().forEach(n => {
	const row = document.createElement("div");
	const box = document.createElement("input");
	box.type = "checkbox";
	box.id = "mine-" + n.id();
	box.checked = mine.has(n.id());
	box.addEventListener("change", () => {
		if (box.checked)
			mine.add(n.id());
		else
			mine.delete(n.id());
		updateMine();
		pathfind();
	});
	const label = document.createElement("label");
	label.htmlFor = box.id;
	label.textContent = n.id() + ": " + n.data("name");
	row.append(box, label);
	mineBox.append(row);
});
updateMine();
sourceSelect.value = "RED";
targetSelect.value = "RED";
pathfind();

// Options: Show path description
const showpathdesc = document.getElementById("showpathdesc");
showpathdesc.addEventListener("change", () => {
	document.getElementById("pathdesc").style["display"] = showpathdesc.checked ? "" : "none";
});

const fitPathdesc = () => {
	const top = document.getElementById("pathfind").getBoundingClientRect().bottom;
	document.getElementById("pathdesc").style["max-height"] = Math.max(100, window.innerHeight - top - 24) + "px";
};
window.addEventListener("resize", fitPathdesc);
fitPathdesc();
