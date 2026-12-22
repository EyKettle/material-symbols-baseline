import { icon } from './icon.js'

export { icon }

export default async function fontReducer(options) {
  const { default: createPlugin } = await import('./plugin.js')
  return createPlugin(options)
}
