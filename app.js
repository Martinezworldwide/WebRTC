// Global state
let isCalibrated = false;
let pixelsPerMm = null;
let calibrationObject = null;
let stream = null;
let isProcessing = false;
let isOpenCVReady = false;

// Keep an unmodified copy of the last source image for re-analysis / calibration
let originalCanvas = null;

// Reference object sizes in mm
const REFERENCE_SIZES = {
    quarter: 24.26,
    penny: 19.05
};

// Fallback scale when user skips calibration (approximate only)
const DEFAULT_PIXELS_PER_MM = 5;

// Local proxy endpoint — forwards to PoopCheck live demo API (no local data storage)
const ANALYZE_API_URL = "/api/analyze";

const webrtcConfig = {
    video: {
        facingMode: { ideal: "environment" },
        width: { ideal: 1280 },
        height: { ideal: 720 },
        frameRate: { ideal: 30 }
    },
    audio: false
};

const videoContainer = document.getElementById("videoContainer");
const videoElement = document.getElementById("videoElement");
const captureBtn = document.getElementById("captureBtn");
const closeCamera = document.getElementById("closeCamera");
const loadingElement = document.querySelector(".loading");
const resultElement = document.getElementById("result");

// Show/hide the full-screen status overlay
function setLoading(visible, message) {
    if (message) {
        loadingElement.textContent = message;
    }
    loadingElement.classList.toggle("visible", visible);
    loadingElement.style.display = visible ? "flex" : "none";
}

// App is ready immediately; OpenCV loads in background for optional calibration only
function initApp() {
    setLoading(false, "Ready");
    resultElement.textContent = "Upload an image or take a photo to begin AI analysis";
}

// Called only after OpenCV WASM runtime is fully initialized (calibration feature)
function onOpenCvReady() {
    if (isOpenCVReady) return;
    isOpenCVReady = true;
    console.log("OpenCV.js is ready (optional calibration)");
}

// Bind OpenCV ready callback in background — not required for AI analysis
function bindOpenCvReady() {
    const tryBind = () => {
        if (typeof cv === "undefined") {
            setTimeout(tryBind, 50);
            return;
        }

        if (typeof cv.getBuildInformation === "function") {
            onOpenCvReady();
            return;
        }

        cv.onRuntimeInitialized = onOpenCvReady;

        setTimeout(() => {
            if (!isOpenCVReady && typeof cv !== "undefined" && typeof cv.Mat === "function") {
                onOpenCvReady();
            }
        }, 8000);
    };

    tryBind();
}

window.onOpenCvReady = onOpenCvReady;
initApp();
bindOpenCvReady();

document.getElementById("calibrationToggle").addEventListener("click", function () {
    document.querySelector(".container").classList.toggle("calibration-active");
});

// Copy current display canvas into the preserved original buffer
function saveOriginalFrom(canvas) {
    if (!originalCanvas) {
        originalCanvas = document.createElement("canvas");
    }
    originalCanvas.width = canvas.width;
    originalCanvas.height = canvas.height;
    originalCanvas.getContext("2d").drawImage(canvas, 0, 0);
}

// Restore display canvas from the preserved original (before drawing overlays)
function restoreOriginalTo(canvas) {
    if (!originalCanvas) return;
    canvas.width = originalCanvas.width;
    canvas.height = originalCanvas.height;
    canvas.getContext("2d").drawImage(originalCanvas, 0, 0);
}

async function startCamera() {
    try {
        if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
            throw new Error("WebRTC is not supported in this browser");
        }

        stream = await navigator.mediaDevices.getUserMedia(webrtcConfig);

        const track = stream.getVideoTracks()[0];
        try {
            const capabilities = track.getCapabilities ? track.getCapabilities() : {};
            const settings = {};
            if (capabilities.width && capabilities.width.max) {
                settings.width = Math.min(capabilities.width.max, 1920);
            }
            if (capabilities.height && capabilities.height.max) {
                settings.height = Math.min(capabilities.height.max, 1080);
            }
            if (Object.keys(settings).length > 0) {
                await track.applyConstraints(settings);
            }
        } catch (constraintErr) {
            console.warn("Could not apply optional camera constraints:", constraintErr);
        }

        videoElement.srcObject = stream;
        await videoElement.play();

        videoContainer.style.display = "block";
        captureBtn.style.display = "block";
        closeCamera.style.display = "block";

        handleOrientationChange();
        window.addEventListener("orientationchange", handleOrientationChange);
    } catch (err) {
        console.error("Camera error:", err);
        alert("Could not access camera. Please check permissions or use image upload instead.");
    }
}

function handleOrientationChange() {
    if (videoElement) {
        videoElement.style.transform = "none";
    }
}

function stopCamera() {
    if (stream) {
        stream.getTracks().forEach((track) => {
            track.stop();
        });
        stream = null;
        videoElement.srcObject = null;
    }
    videoContainer.style.display = "none";
    captureBtn.style.display = "none";
    closeCamera.style.display = "none";
    window.removeEventListener("orientationchange", handleOrientationChange);
}

document.getElementById("cameraBtn").addEventListener("click", startCamera);
closeCamera.addEventListener("click", stopCamera);

captureBtn.addEventListener("click", function () {
    if (!stream) return;

    const canvas = document.getElementById("canvas");
    const track = stream.getVideoTracks()[0];
    const settings = track.getSettings();

    canvas.width = videoElement.videoWidth || settings.width || 640;
    canvas.height = videoElement.videoHeight || settings.height || 480;
    const ctx = canvas.getContext("2d");
    ctx.setTransform(1, 0, 0, 1, 0, 0);

    if (settings.facingMode === "user") {
        ctx.translate(canvas.width, 0);
        ctx.scale(-1, 1);
    }

    ctx.drawImage(videoElement, 0, 0, canvas.width, canvas.height);
    ctx.setTransform(1, 0, 0, 1, 0, 0);

    saveOriginalFrom(canvas);
    stopCamera();
    processImage(canvas);
});

document.getElementById("referenceObject").addEventListener("change", function (e) {
    document.getElementById("customSize").style.display =
        e.target.value === "custom" ? "block" : "none";
});

document.getElementById("calibrateBtn").addEventListener("click", function () {
    if (!originalCanvas) {
        alert("Upload or capture an image before calibrating.");
        return;
    }

    if (!isOpenCVReady) {
        alert("Calibration is still loading. Wait a few seconds and try again.");
        return;
    }

    calibrationObject = document.getElementById("referenceObject").value;
    let referenceSize;

    if (calibrationObject === "custom") {
        referenceSize = parseFloat(document.getElementById("customSizeInput").value);
        if (!referenceSize || referenceSize <= 0) {
            alert("Please enter a valid size in millimeters");
            return;
        }
    } else {
        referenceSize = REFERENCE_SIZES[calibrationObject];
    }

    document.getElementById("calibrationStatus").textContent =
        "Tap two points on your reference object to measure its diameter";

    startCalibration(referenceSize);
});

function startCalibration(referenceSize) {
    const canvas = document.getElementById("canvas");
    restoreOriginalTo(canvas);

    let points = [];
    const ctx = canvas.getContext("2d");

    function cleanupListeners() {
        canvas.removeEventListener("click", handleClick);
        canvas.removeEventListener("touchstart", handleTouch);
    }

    function handleClick(e) {
        const rect = canvas.getBoundingClientRect();
        const x = (e.clientX - rect.left) * (canvas.width / rect.width);
        const y = (e.clientY - rect.top) * (canvas.height / rect.height);

        points.push({ x, y });

        ctx.fillStyle = "red";
        ctx.beginPath();
        ctx.arc(x, y, 5, 0, 2 * Math.PI);
        ctx.fill();

        if (points.length === 2) {
            const distance = Math.sqrt(
                Math.pow(points[1].x - points[0].x, 2) +
                    Math.pow(points[1].y - points[0].y, 2)
            );

            pixelsPerMm = distance / referenceSize;
            isCalibrated = true;

            ctx.beginPath();
            ctx.moveTo(points[0].x, points[0].y);
            ctx.lineTo(points[1].x, points[1].y);
            ctx.strokeStyle = "red";
            ctx.lineWidth = 2;
            ctx.stroke();

            document.getElementById("calibrationStatus").textContent =
                `Calibrated: ${referenceSize}mm = ${distance.toFixed(1)}px`;

            cleanupListeners();
            restoreOriginalTo(canvas);
            processImage(canvas);
        }
    }

    function handleTouch(e) {
        e.preventDefault();
        const touch = e.touches[0];
        handleClick({
            clientX: touch.clientX,
            clientY: touch.clientY
        });
    }

    cleanupListeners();
    canvas.addEventListener("click", handleClick);
    canvas.addEventListener("touchstart", handleTouch, { passive: false });
}

document.getElementById("imageUpload").addEventListener("change", function (event) {
    if (!event.target.files || !event.target.files[0]) return;

    setLoading(true, "Loading image...");

    const file = event.target.files[0];
    const img = new Image();
    const objectUrl = URL.createObjectURL(file);
    img.src = objectUrl;

    img.onload = function () {
        const canvas = document.getElementById("canvas");
        const ctx = canvas.getContext("2d");

        const maxWidth = Math.min(window.innerWidth * 0.9, 1280);
        const maxHeight = Math.min(window.innerHeight * 0.6, 1280);
        let width = img.width;
        let height = img.height;

        const ratio = Math.min(maxWidth / width, maxHeight / height, 1);
        width = Math.max(1, Math.round(width * ratio));
        height = Math.max(1, Math.round(height * ratio));

        canvas.width = width;
        canvas.height = height;
        ctx.drawImage(img, 0, 0, width, height);

        URL.revokeObjectURL(objectUrl);
        saveOriginalFrom(canvas);
        processImage(canvas);
    };

    img.onerror = function () {
        setLoading(false);
        alert("Error loading image. Please try a different image.");
        URL.revokeObjectURL(objectUrl);
    };
});

// Convert canvas to JPEG blob for upload (sent live to proxy — not saved locally)
function canvasToJpegBlob(canvas) {
    return new Promise((resolve, reject) => {
        canvas.toBlob(
            (blob) => {
                if (blob) resolve(blob);
                else reject(new Error("Could not encode image"));
            },
            "image/jpeg",
            0.92
        );
    });
}

// Parse PoopCheck SSE stream from the local proxy
async function analyzeWithPoopCheck(canvas) {
    const blob = await canvasToJpegBlob(canvas);
    const formData = new FormData();
    formData.append("image", blob, "stool.jpg");

    const response = await fetch(ANALYZE_API_URL, {
        method: "POST",
        body: formData
    });

    if (response.status === 429) {
        throw new Error("Daily AI scan limit reached. Try again tomorrow.");
    }

    if (!response.ok) {
        const errBody = await response.json().catch(() => null);
        throw new Error(errBody?.error || `AI analysis failed (${response.status})`);
    }

    const reader = response.body?.getReader();
    if (!reader) {
        throw new Error("Streaming response not supported in this browser");
    }

    const decoder = new TextDecoder();
    let buffer = "";
    let eventType = "";
    let dataLines = [];
    let finalResult = null;
    let lastProgress = null;

    const dispatchEvent = (type, dataText) => {
        const payload = JSON.parse(dataText);
        if (type === "progress") {
            lastProgress = payload;
            setLoading(true, payload.label || "Analyzing...");
        } else if (type === "result") {
            finalResult = payload;
        } else if (type === "error") {
            throw new Error(payload.message || "AI analysis failed");
        }
    };

    const handleLine = (line) => {
        if (line.startsWith("event: ")) {
            if (eventType && dataLines.length > 0) {
                dispatchEvent(eventType, dataLines.join(""));
            }
            eventType = line.slice(7).trim();
            dataLines = [];
            return;
        }

        if (line.startsWith("data: ")) {
            dataLines.push(line.slice(6));
            return;
        }

        if (line === "" && eventType && dataLines.length > 0) {
            dispatchEvent(eventType, dataLines.join(""));
            eventType = "";
            dataLines = [];
        }
    };

    while (true) {
        const { done, value } = await reader.read();
        if (done) break;

        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split("\n");
        buffer = lines.pop() || "";

        for (const line of lines) {
            handleLine(line);
        }
    }

    if (buffer.trim()) {
        handleLine(buffer);
    }
    if (eventType && dataLines.length > 0) {
        dispatchEvent(eventType, dataLines.join(""));
    }

    if (!finalResult) {
        throw new Error(lastProgress?.label || "No AI result returned");
    }

    return finalResult;
}

// Render PoopCheck AI response in the results panel
function formatPoopCheckResult(data) {
    const pred = data.primaryPrediction;
    const general = data.aiScreening?.general;
    const statusColor = {
        green: "#2e7d32",
        yellow: "#ef6c00",
        red: "#c62828"
    };

    let html = `<strong>Bristol Scale: ${pred.type}</strong><br>`;
    html += `Confidence: ${Number(pred.confidence).toFixed(1)}%<br><br>`;

    if (general) {
        html += `Color: ${general.color}<br>`;
        html += `Consistency: ${general.consistency}<br>`;
        html += `Shape: ${general.shape}<br>`;
        html += `Quantity: ${general.quantity}<br>`;
        if (general.blood) html += `Blood: ${general.blood}<br>`;
        if (general.mucus) html += `Mucus: ${general.mucus}<br>`;
        html += "<br>";
    }

    if (data.analysis) {
        html += `<em>${data.analysis}</em><br><br>`;
    }

    if (data.screenings) {
        html += "<strong>Health Screening</strong><br>";
        for (const [name, item] of Object.entries(data.screenings)) {
            const dotColor = statusColor[item.status] || "#666";
            html += `<span style="color:${dotColor}">&#9679;</span> `;
            html += `${name}: ${item.recap}<br>`;
        }
        html += "<br>";
    }

    if (data.actionToConsider) {
        html += `<strong>Action:</strong> ${data.actionToConsider}<br>`;
        if (data.actionDescription) {
            html += `<span style="color:#555">${data.actionDescription}</span><br>`;
        }
    }

    html +=
        "<br><small>AI via PoopCheck live API. Image sent for analysis only — not stored on this device.</small>";
    return html;
}

// Soft score 0..1 for stool-like RGBA color (local fallback only)
function stoolColorScore(mean) {
    const r = mean[0];
    const g = mean[1];
    const b = mean[2];
    const brightness = (r + g + b) / 3;

    if (brightness > 215) return 0;
    if (brightness < 12) return 0.05;

    const warmBias = r - b;
    const rgClose = Math.abs(r - g);
    let score = 0;

    if (warmBias >= 8 && r >= g - 15) score += 0.45;
    else if (warmBias >= 0 && r >= b) score += 0.25;

    if (rgClose < 45) score += 0.2;
    if (brightness >= 25 && brightness <= 170) score += 0.25;
    else if (brightness < 25) score += 0.1;

    if (Math.abs(r - g) < 8 && Math.abs(g - b) < 8 && brightness > 140) score *= 0.15;

    return Math.max(0, Math.min(1, score));
}

function classifyBristol(roundness, aspectRatio, solidity) {
    if (roundness > 0.65 && aspectRatio < 1.7) {
        return { bssType: "Type 1-2", sizeInfo: "Separate hard lumps" };
    }
    if (aspectRatio >= 2.0 || (aspectRatio >= 1.6 && solidity > 0.7)) {
        return { bssType: "Type 3-4", sizeInfo: "Sausage or snake-like (ideal range often 3-4)" };
    }
    if (roundness > 0.4 && aspectRatio < 2.2 && solidity > 0.55) {
        return { bssType: "Type 5", sizeInfo: "Soft blobs with clear edges" };
    }
    if (solidity < 0.5 || roundness < 0.35) {
        return { bssType: "Type 6-7", sizeInfo: "Mushy or liquid" };
    }
    return { bssType: "Type 5-6", sizeInfo: "Soft / loose consistency" };
}

// Local OpenCV fallback when AI proxy is unavailable
function runLocalDetection(canvas) {
    return new Promise((resolve, reject) => {
        if (!isOpenCVReady) {
            reject(new Error("Local fallback unavailable (OpenCV still loading)"));
            return;
        }

        const mats = [];
        const track = (mat) => {
            mats.push(mat);
            return mat;
        };

        try {
            if (originalCanvas) {
                restoreOriginalTo(canvas);
            }

            const src = track(cv.imread(canvas));
            if (src.empty()) {
                throw new Error("Failed to load image data");
            }

            const gray = track(new cv.Mat());
            const blur = track(new cv.Mat());
            const darkOtsu = track(new cv.Mat());
            const darkFixed = track(new cv.Mat());
            const combined = track(new cv.Mat());
            const cleaned = track(new cv.Mat());
            const contours = track(new cv.MatVector());
            const hierarchy = track(new cv.Mat());
            const display = track(src.clone());

            cv.cvtColor(src, gray, cv.COLOR_RGBA2GRAY);
            cv.GaussianBlur(gray, blur, new cv.Size(5, 5), 0, 0, cv.BORDER_DEFAULT);
            cv.threshold(blur, darkOtsu, 0, 255, cv.THRESH_BINARY_INV + cv.THRESH_OTSU);
            cv.threshold(blur, darkFixed, 145, 255, cv.THRESH_BINARY_INV);
            cv.bitwise_or(darkOtsu, darkFixed, combined);

            const kOpen = track(cv.getStructuringElement(cv.MORPH_ELLIPSE, new cv.Size(3, 3)));
            const kClose = track(cv.getStructuringElement(cv.MORPH_ELLIPSE, new cv.Size(9, 9)));
            cv.morphologyEx(combined, cleaned, cv.MORPH_OPEN, kOpen);
            cv.morphologyEx(cleaned, cleaned, cv.MORPH_CLOSE, kClose);

            cv.findContours(cleaned, contours, hierarchy, cv.RETR_EXTERNAL, cv.CHAIN_APPROX_SIMPLE);

            const totalArea = src.rows * src.cols;
            const minArea = totalArea * 0.003;
            const maxArea = totalArea * 0.65;
            const imageMean = cv.mean(src);
            const imageBrightness = (imageMean[0] + imageMean[1] + imageMean[2]) / 3;
            const candidates = [];

            for (let i = 0; i < contours.size(); i++) {
                const contour = contours.get(i);
                const area = cv.contourArea(contour);
                if (area <= minArea || area >= maxArea) continue;

                const perimeter = cv.arcLength(contour, true);
                if (perimeter < 1) continue;

                const roundness = (4 * Math.PI * area) / (perimeter * perimeter);
                const rect = cv.boundingRect(contour);
                const length = Math.max(rect.width, rect.height);
                const widthPx = Math.min(rect.width, rect.height);
                const aspectRatio = widthPx > 0 ? length / widthPx : 0;
                const rectArea = Math.max(1, rect.width * rect.height);
                const solidity = area / rectArea;

                const roi = src.roi(rect);
                const mean = cv.mean(roi);
                roi.delete();
                const colorScore = stoolColorScore(mean);
                if (colorScore < 0.18) continue;

                const areaRatio = area / totalArea;
                let score = colorScore * 2.2 + solidity * 0.9 + Math.min(areaRatio * 10, 1.4);
                if (solidity < 0.22) score -= 1.0;
                if (areaRatio > 0.45) score -= 0.5;

                const localBrightness = (mean[0] + mean[1] + mean[2]) / 3;
                if (imageBrightness - localBrightness > 35) score += 0.7;
                if (mean[0] > mean[2] + 5) score += 0.25;

                // Penalize toilet-rim edges hugging the image border (common false positive)
                const edgeMargin = Math.min(src.cols, src.rows) * 0.04;
                const touchesEdge =
                    rect.x <= edgeMargin ||
                    rect.y <= edgeMargin ||
                    rect.x + rect.width >= src.cols - edgeMargin ||
                    rect.y + rect.height >= src.rows - edgeMargin;
                if (touchesEdge && aspectRatio > 2.5) score -= 1.5;

                // Prefer stool mass near the center of the bowl photo
                const centerX = rect.x + rect.width / 2;
                const centerY = rect.y + rect.height / 2;
                const normDx = Math.abs(centerX - src.cols / 2) / (src.cols / 2);
                const normDy = Math.abs(centerY - src.rows / 2) / (src.rows / 2);
                const centerDistance = Math.sqrt(normDx * normDx + normDy * normDy);
                score += Math.max(0, 0.8 - centerDistance * 0.8);

                candidates.push({
                    index: i,
                    area,
                    roundness,
                    length,
                    width: widthPx,
                    aspectRatio,
                    solidity,
                    rect,
                    score
                });
            }

            let resultText = "No stool detected (local fallback)";

            if (candidates.length > 0) {
                candidates.sort((a, b) => b.score - a.score);
                const best = candidates[0];
                const pxPerMm = isCalibrated ? pixelsPerMm : DEFAULT_PIXELS_PER_MM;
                const lengthMm = best.length / pxPerMm;
                const widthMm = best.width / pxPerMm;
                const { bssType, sizeInfo } = classifyBristol(
                    best.roundness,
                    best.aspectRatio,
                    best.solidity
                );

                let sizeClass = "Large";
                if (lengthMm < 30) sizeClass = "Small";
                else if (lengthMm < 50) sizeClass = "Medium";

                resultText =
                    `<strong>Local fallback result</strong><br>` +
                    `Size: ${sizeClass}<br>` +
                    `Length: ${lengthMm.toFixed(1)}mm<br>` +
                    `Width: ${widthMm.toFixed(1)}mm<br>` +
                    `Bristol Scale: ${bssType}<br>` +
                    `${sizeInfo}<br>` +
                    `Confidence: ${(Math.min(best.score / 3, 1) * 100).toFixed(0)}%`;

                const color = new cv.Scalar(255, 0, 0, 255);
                cv.drawContours(display, contours, best.index, color, 2);
                cv.rectangle(
                    display,
                    new cv.Point(best.rect.x, best.rect.y),
                    new cv.Point(best.rect.x + best.rect.width, best.rect.y + best.rect.height),
                    color,
                    2
                );
            }

            cv.imshow(canvas, display);
            resolve(resultText);
        } catch (err) {
            reject(err);
        } finally {
            while (mats.length) {
                const m = mats.pop();
                try {
                    if (m && typeof m.delete === "function") m.delete();
                } catch (_) {
                    /* already freed */
                }
            }
        }
    });
}

// Primary path: PoopCheck live AI. Fallback: local OpenCV if proxy fails.
async function processImage(canvas) {
    if (isProcessing) return;
    isProcessing = true;

    if (originalCanvas) {
        restoreOriginalTo(canvas);
    }

    try {
        setLoading(true, "Uploading image for AI analysis...");
        const aiResult = await analyzeWithPoopCheck(canvas);
        resultElement.innerHTML = formatPoopCheckResult(aiResult);
    } catch (aiErr) {
        console.warn("AI analysis failed, using local fallback:", aiErr);
        try {
            setLoading(true, "AI unavailable — running local detection...");
            const localHtml = await runLocalDetection(canvas);
            resultElement.innerHTML =
                `${localHtml}<br><br><small>AI error: ${aiErr.message}</small>`;
        } catch (localErr) {
            console.error("Local fallback failed:", localErr);
            resultElement.innerHTML =
                `Error: ${aiErr.message}<br>` +
                `Local fallback: ${localErr.message}<br>` +
                "Make sure start.bat/start.sh is running (proxy server required for AI).";
            if (originalCanvas) {
                restoreOriginalTo(canvas);
            }
        }
    } finally {
        isProcessing = false;
        setLoading(false);
    }
}
