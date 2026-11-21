import type { Shot } from '@hzc/core'

// Original direction notes. Each entry has distinct guidance for a still and for movement.
export const SHOT_RECIPES = [
  { name: '侧光显纹', camera: '微距固定机位', still: '取主体表面有辨识度的一处纹理，侧后方窄光，焦平面与纹理平行。', motion: '机位不动，一束柔光慢慢扫过表面，在纹理最清楚处停住。' },
  { name: '遮挡揭示', camera: '近景横向移轨', still: '用近处的虚焦前景遮住主体的一部分，主体轮廓与背景分离。', motion: '镜头横移越过前景，逐渐露出完整主体，在无遮挡的位置停稳。' },
  { name: '操作实证', camera: '俯拍中近景', still: '从正上方构图，工具与操作对象都在画内，动作起点清晰可见。', motion: '固定机位，只完成一个实际操作，留下清楚的完成状态供观众观察。' },
  { name: '焦点交接', camera: '固定机位拉焦', still: '前后景各有一个相关细节，前景清晰，后景可辨轮廓。', motion: '机位与物体不动，焦点从前景细节平滑转移到后景主体并停住。' },
  { name: '轮廓环绕', camera: '中景小弧线环绕', still: '主体完整入镜，背后使用轮廓光，留出侧面结构的空间。', motion: '保持主体居中，以固定半径小幅环绕，展示正侧面的形状变化。' },
  { name: '留白定格', camera: '正面全景缓停', still: '主体放在画面一侧，另一侧保持简洁，留给后期标题。', motion: '镜头缓慢后移并停住，最后一拍保持完整轮廓和标题留白。' },
]

export function applyShotRecipe<T extends Shot>(shot: T, recipe: typeof SHOT_RECIPES[number]): T {
  const append = (text: string, note: string) => text.split('\n').includes(note) ? text : [text.trimEnd(), note].filter(Boolean).join('\n')
  return { ...shot, camera: recipe.camera, imagePrompt: append(shot.imagePrompt || shot.visual, recipe.still), videoPrompt: append(shot.videoPrompt || shot.visual, recipe.motion) }
}
