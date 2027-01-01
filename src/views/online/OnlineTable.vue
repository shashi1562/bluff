<script setup>
import { useRoomStore } from '../../stores/room.js'
import TableView from '../TableView.vue'
import ChatPanel from '../../components/ChatPanel.vue'

const room = useRoomStore()
</script>

<template>
  <TableView :source="room">
    <template #chat>
      <ChatPanel />
    </template>
  </TableView>
</template>
