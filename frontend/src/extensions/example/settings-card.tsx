import { Card, CardContent } from '@/components/ui/card'

import { useExampleStrings } from './strings'

export default function ExampleSettingsCard() {
  return (
    <Card>
      <CardContent>{useExampleStrings().account}</CardContent>
    </Card>
  )
}
