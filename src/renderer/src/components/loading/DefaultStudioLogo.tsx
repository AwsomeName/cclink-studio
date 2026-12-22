import logo from '../../../../../resources/icon.png'

export function DefaultStudioLogo({ size = 48 }: { size?: number }): React.ReactElement {
  return <img src={logo} width={size} height={size} alt="" />
}
