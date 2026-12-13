"""Face detector for the Reel framing (OpenCV YuNet, MIT, ONNX, ~230 KB, CPU, offline).

usage: face_detect.py <model.onnx> <image>
Prints one JSON object: {"w": W, "h": H, "faces": [{"x","y","w","h","score","eyes":[[x,y],[x,y]],"nose":[x,y]}...]}
in the pixel coordinates of the given image (the caller passes an upright, size-limited copy).
Exit code 0 with an empty list when no face is found; non-zero only when OpenCV or the model is unusable.
"""
import json
import sys

import cv2


def main():
    model, path = sys.argv[1], sys.argv[2]
    img = cv2.imread(path)
    if img is None:
        raise SystemExit("cannot read image")
    h, w = img.shape[:2]
    detector = cv2.FaceDetectorYN.create(model, "", (w, h), 0.6, 0.3, 5000)
    detector.setInputSize((w, h))
    _, rows = detector.detect(img)
    faces = []
    for r in rows if rows is not None else []:
        x, y, fw, fh = [float(v) for v in r[:4]]
        # landmarks: right eye, left eye, nose tip, right mouth corner, left mouth corner
        faces.append(
            {
                "x": x,
                "y": y,
                "w": fw,
                "h": fh,
                "score": float(r[14]),
                "eyes": [[float(r[4]), float(r[5])], [float(r[6]), float(r[7])]],
                "nose": [float(r[8]), float(r[9])],
            }
        )
    print(json.dumps({"w": w, "h": h, "faces": faces}))


if __name__ == "__main__":
    main()
