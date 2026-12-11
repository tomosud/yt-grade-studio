"""評価セットの各画像に models/degrade.onnx を掛け、パラメータを並べて書き出す (tools/eval_degrade.js の第 2 引数に渡す)。
  python tools/predict_eval.py <work>/eval/cases models/degrade.onnx <work>/eval/ml_params.f32
"""
import json, os, sys
import numpy as np
from PIL import Image
import onnxruntime as ort

d, onnx, out = sys.argv[1:4]
sess = ort.InferenceSession(onnx, providers=['CPUExecutionProvider'])
res = []
for c in json.load(open(os.path.join(d, 'index.json'))):
    g = np.fromfile(os.path.join(d, c['id'] + '_graded.rgb'), np.uint8).reshape(256, 256, 3)
    x = np.asarray(Image.fromarray(g).resize((224, 224), Image.BILINEAR), np.float32) / 255  # ブラウザと同じく 224 に縮めて入れる
    res.append(sess.run(None, {'image': x.transpose(2, 0, 1)[None]})[0])
np.concatenate(res).astype(np.float32).tofile(out)
print('wrote', len(res), 'x', res[0].size)
